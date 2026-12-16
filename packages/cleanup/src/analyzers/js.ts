import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { nodeRunner, nodeTool, run } from "../run.ts";
import type { Finding } from "../types.ts";

type Draft = Omit<Finding, "id">;

interface KnipIssue {
  file: string;
  files?: { name: string }[];
  dependencies?: { name: string; line?: number }[];
  devDependencies?: { name: string; line?: number }[];
  exports?: { name: string; line?: number }[];
  types?: { name: string; line?: number }[];
  unlisted?: { name: string; line?: number }[];
}

/** knip: unused files, exports and packages in JavaScript and TypeScript projects. */
export async function knip(root: string): Promise<{ findings: Draft[]; skipped?: string }> {
  if (!existsSync(path.join(root, "package.json"))) return { findings: [] };
  const node = nodeRunner();
  const r = await run(node.bin, [nodeTool("knip"), "--reporter", "json", "--no-progress", "--no-exit-code", "--no-config-hints"], root, undefined, node.env);
  let data: { issues?: KnipIssue[] };
  try {
    data = JSON.parse(r.stdout.slice(r.stdout.indexOf("{")));
  } catch {
    return { findings: [], skipped: firstLine(r.stderr) || "knip did not return a report" };
  }
  const out: Draft[] = [];
  const lines = (file: string) => {
    try {
      return readFileSync(path.join(root, file), "utf8").split("\n");
    } catch {
      return [];
    }
  };
  for (const issue of data.issues ?? []) {
    for (const f of issue.files ?? []) {
      out.push({
        kind: "unused-file",
        title: `${f.name} is not imported anywhere`,
        file: f.name,
        evidence: "No import, entry point or config in the project reaches this file.",
        confidence: "high",
        caution: "Files loaded by name at run time (dynamic import, plugin lists, CLI scripts) look unused to static analysis.",
        fix: { type: "delete-file", path: f.name },
        source: "knip",
      });
    }
    for (const kind of ["dependencies", "devDependencies"] as const) {
      for (const d of issue[kind] ?? []) {
        out.push({
          kind: "unused-dependency",
          title: `${d.name} is installed but never imported`,
          file: issue.file,
          line: d.line,
          evidence: `Listed in ${kind} of ${issue.file}; no source file imports it.`,
          confidence: kind === "devDependencies" ? "medium" : "high",
          caution: "Packages used only from a config file, a CLI command or at run time can look unused.",
          fix: { type: "remove-dependency", manifest: issue.file, name: d.name },
          source: "knip",
        });
      }
    }
    for (const d of issue.unlisted ?? []) {
      out.push({
        kind: "missing-dependency",
        title: `${d.name} is imported but not in package.json`,
        file: issue.file,
        line: d.line,
        evidence: "It works now only because something else installed it. A fresh install can break.",
        confidence: "high",
        source: "knip",
      });
    }
    const src = issue.exports?.length || issue.types?.length ? lines(issue.file) : [];
    for (const e of [...(issue.exports ?? []), ...(issue.types ?? [])]) {
      const text = e.line ? src[e.line - 1] : undefined;
      const canUnexport = text !== undefined && /^\s*export\s+(async\s+)?(function|const|let|class|type|interface|enum)\b/.test(text);
      out.push({
        kind: "unused-export",
        title: `${e.name} is exported but nothing imports it`,
        file: issue.file,
        line: e.line,
        evidence: `Exported from ${issue.file}; no other file imports ${e.name}.`,
        confidence: "medium",
        caution: "Public APIs of a library, or names used by a framework convention, are exported on purpose.",
        fix: canUnexport ? { type: "unexport", path: issue.file, line: e.line!, expect: text! } : undefined,
        source: "knip",
      });
    }
  }
  return { findings: out };
}

interface JscpdDup {
  lines: number;
  fragment: string;
  firstFile: { name: string; start: number; end: number };
  secondFile: { name: string; start: number; end: number };
}

/** jscpd: copy-pasted blocks, any language. Explained, never removed automatically. */
export async function jscpd(root: string, files: string[]): Promise<{ findings: Draft[]; skipped?: string }> {
  const sources = files.filter((f) => /\.(m?[jt]sx?|py)$/.test(f));
  if (sources.length < 2) return { findings: [] };
  const out = mkdtempSync(path.join(tmpdir(), "wb-jscpd-"));
  try {
    const node = nodeRunner();
    const r = await run(
      node.bin,
      [nodeTool("jscpd"), "--reporters", "json", "--output", out, "--min-lines", "6", "--min-tokens", "50", "--ignore", "**/node_modules/**,**/.venv/**,**/dist/**,**/build/**,**/*.min.js,**/fixtures/**", "."],
      root,
      undefined,
      node.env,
    );
    const file = path.join(out, "jscpd-report.json");
    if (!existsSync(file)) return { findings: [], skipped: firstLine(r.stderr) || "jscpd did not return a report" };
    const report = JSON.parse(readFileSync(file, "utf8")) as { duplicates?: JscpdDup[] };
    for (const d of report.duplicates ?? []) for (const f of [d.firstFile, d.secondFile]) f.name = f.name.replace(/\\/g, "/").replace(/^\.\//, "");
    return {
      findings: (report.duplicates ?? []).map((d) => ({
        kind: "duplicate" as const,
        title: `${d.lines} lines duplicated in ${d.firstFile.name} and ${d.secondFile.name}`,
        file: d.secondFile.name,
        line: d.secondFile.start,
        evidence: `${d.firstFile.name}:${d.firstFile.start}-${d.firstFile.end} and ${d.secondFile.name}:${d.secondFile.start}-${d.secondFile.end} are the same code. A fix in one will be missed in the other.`,
        confidence: d.lines >= 10 ? ("high" as const) : ("medium" as const),
        caution: "Merging them is a design choice (where the shared helper lives), so Workbench leaves it to you or a step card.",
        source: "jscpd" as const,
      })),
    };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

const firstLine = (s: string) => s.trim().split("\n")[0] ?? "";
