import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pyTool } from "../run.ts";
import type { Finding } from "../types.ts";

type Draft = Omit<Finding, "id">;

const hasPythonProject = (root: string) => ["pyproject.toml", "requirements.txt", "setup.py", "setup.cfg"].some((f) => existsSync(path.join(root, f)));

/** deptry: packages declared but unused, and imported but undeclared. */
export async function deptry(root: string): Promise<{ findings: Draft[]; skipped?: string }> {
  if (!hasPythonProject(root)) return { findings: [] };
  const dir = mkdtempSync(path.join(tmpdir(), "wb-deptry-"));
  const out = path.join(dir, "out.json");
  try {
    const r = await pyTool("deptry", [".", "--json-output", out], root);
    if (!existsSync(out)) return { findings: [], skipped: r.missing ? r.stderr : (r.stderr.trim().split("\n").pop() ?? "deptry failed") };
    const items = JSON.parse(readFileSync(out, "utf8")) as Array<{ error: { code: string; message: string }; module: string; location: { file: string; line: number | null } }>;
    const manifest = existsSync(path.join(root, "pyproject.toml")) ? "pyproject.toml" : "requirements.txt";
    const findings: Draft[] = [];
    for (const it of items) {
      const file = it.location.file.replace(/\\/g, "/");
      if (it.error.code === "DEP002") {
        findings.push({
          kind: "unused-dependency",
          title: `${it.module} is declared but never imported`,
          file,
          evidence: it.error.message,
          confidence: "high",
          caution: "Packages used only as a CLI, a plugin or a database driver loaded by URL can look unused.",
          fix: { type: "remove-dependency", manifest, name: it.module },
          source: "deptry",
        });
      } else if (it.error.code === "DEP001" || it.error.code === "DEP003") {
        findings.push({
          kind: "missing-dependency",
          title: `${it.module} is imported but not declared`,
          file,
          line: it.location.line ?? undefined,
          evidence: `${it.error.message}. A fresh install of this project will fail on this import.`,
          confidence: "high",
          source: "deptry",
        });
      }
    }
    return { findings };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** vulture: unused functions, classes and variables in Python. */
export async function vulture(root: string, pyFiles: string[]): Promise<{ findings: Draft[]; skipped?: string }> {
  if (pyFiles.length === 0) return { findings: [] };
  const r = await pyTool("vulture", [".", "--min-confidence", "60", "--exclude", ".venv,venv,node_modules,build,dist"], root);
  if (r.missing) return { findings: [], skipped: r.stderr };
  const findings: Draft[] = [];
  const cache = new Map<string, string[]>();
  const linesOf = (f: string) => {
    if (!cache.has(f)) {
      try {
        cache.set(f, readFileSync(path.join(root, f), "utf8").split("\n"));
      } catch {
        cache.set(f, []);
      }
    }
    return cache.get(f)!;
  };
  for (const line of r.stdout.split("\n")) {
    const m = /^(.+?):(\d+): unused (function|class|method|variable|attribute|import|property) '([^']+)' \((\d+)% confidence/.exec(line.trim());
    if (!m) continue;
    const [, file, ln, what, name, conf] = m;
    if (what === "variable" && Number(conf) === 100) continue; // unused arguments: noise, not junk
    // A decorated function is registered with a framework (a route, a CLI command, a fixture): not junk.
    // vulture may print absolute paths (Windows, short 8.3 names): map them back to a project file.
    const norm = file!.replace(/\\/g, "/").replace(/^\.\//, "");
    const rel = pyFiles.includes(norm) ? norm : (pyFiles.filter((f) => norm.endsWith("/" + f)).sort((a, b) => b.length - a.length)[0] ?? norm);
    const src = linesOf(rel);
    let k = Number(ln) - 2;
    while (k >= 0 && (src[k] ?? "").trim() === "") k--;
    if (k >= 0 && (src[k] ?? "").trim().startsWith("@")) continue;
    const block = what === "function" || what === "class" ? pyBlock(src, Number(ln)) : null;
    findings.push({
      kind: "unused-code",
      title: `${what} ${name} is never used`,
      file: rel,
      line: Number(ln),
      evidence: `Nothing in the project calls or reads ${name}.`,
      confidence: Number(conf) >= 90 ? "high" : "medium",
      caution: "Route handlers, CLI commands and anything called by a framework or by name look unused to static analysis.",
      fix: block ? { type: "remove-lines", path: rel, start: block.start, end: block.end, expect: src.slice(block.start - 1, block.end).join("\n") } : undefined,
      source: "vulture",
    });
  }
  return { findings };
}

/** Lines of a top-level `def`/`class` (1-based, inclusive), ending before the next code at its indent. */
export function pyBlock(src: string[], line: number): { start: number; end: number } | null {
  const head = src[line - 1];
  if (head === undefined || !/^(async\s+def|def|class)\s/.test(head)) return null; // top level only
  let end = line;
  for (let k = line; k < src.length; k++) {
    const l = src[k]!;
    if (l.trim() === "") continue;
    if (!/^\s/.test(l)) break;
    end = k + 1;
  }
  return { start: line, end };
}
