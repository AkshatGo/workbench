import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { resolveInside } from "@workbench/core";
import type { Finding, Fix } from "./types.ts";

export interface FixReport {
  applied: Finding[];
  skipped: { finding: Finding; reason: string }[];
  /** Repo-relative files that changed or were deleted. */
  touched: string[];
}

/**
 * Apply fixes to a working copy. Every fix checks that the code still reads the
 * way it did at scan time; anything that moved is skipped, never guessed.
 */
export function applyFixes(root: string, findings: Finding[]): FixReport {
  const report: FixReport = { applied: [], skipped: [], touched: [] };
  const touched = new Set<string>();
  const withFix = findings.filter((f): f is Finding & { fix: Fix } => {
    if (f.fix) return true;
    report.skipped.push({ finding: f, reason: "Nothing to apply automatically; this one needs your judgement." });
    return false;
  });

  // 1. Whole files first, so line edits inside a deleted file are skipped cleanly.
  const deleted = new Set<string>();
  for (const f of withFix.filter((f) => f.fix.type === "delete-file")) {
    const fix = f.fix as Extract<Fix, { type: "delete-file" }>;
    const abs = safePath(root, fix.path);
    if (!abs || !existsSync(abs)) {
      report.skipped.push({ finding: f, reason: `${fix.path} is no longer there.` });
      continue;
    }
    rmSync(abs);
    deleted.add(norm(fix.path));
    touched.add(norm(fix.path));
    report.applied.push(f);
  }

  // 2. Line edits, grouped per file and applied bottom-up so line numbers stay valid.
  const byFile = new Map<string, (Finding & { fix: Extract<Fix, { type: "remove-lines" | "unexport" }> })[]>();
  for (const f of withFix) {
    if (f.fix.type !== "remove-lines" && f.fix.type !== "unexport") continue;
    const file = norm(f.fix.path);
    if (deleted.has(file)) {
      report.skipped.push({ finding: f, reason: `${file} is being deleted.` });
      continue;
    }
    byFile.set(file, [...(byFile.get(file) ?? []), f as Finding & { fix: Extract<Fix, { type: "remove-lines" | "unexport" }> }]);
  }
  for (const [file, list] of byFile) {
    const abs = safePath(root, file);
    if (!abs || !existsSync(abs)) {
      for (const f of list) report.skipped.push({ finding: f, reason: `${file} is no longer there.` });
      continue;
    }
    const original = readFileSync(abs, "utf8");
    const eol = original.includes("\r\n") ? "\r\n" : "\n";
    const lines = original.split(/\r?\n/);
    const start = (f: (typeof list)[number]) => (f.fix.type === "unexport" ? f.fix.line : f.fix.start);
    const end = (f: (typeof list)[number]) => (f.fix.type === "unexport" ? f.fix.line : f.fix.end);
    list.sort((a, b) => start(b) - start(a));
    let floor = Infinity; // lowest line already edited: overlapping edits are skipped
    let changed = false;
    for (const f of list) {
      if (end(f) >= floor) {
        report.skipped.push({ finding: f, reason: "Overlaps another fix in the same place." });
        continue;
      }
      if (f.fix.type === "unexport") {
        const cur = lines[f.fix.line - 1];
        if (cur !== f.fix.expect.replace(/\r$/, "")) {
          report.skipped.push({ finding: f, reason: `${file}:${f.fix.line} changed since the scan.` });
          continue;
        }
        lines[f.fix.line - 1] = cur.replace(/^(\s*)export\s+/, "$1");
      } else {
        const { start: s, end: e } = f.fix;
        const cur = lines.slice(s - 1, e).join("\n");
        if (s < 1 || e > lines.length || cur !== f.fix.expect.replace(/\r\n/g, "\n")) {
          report.skipped.push({ finding: f, reason: `${file}:${s} changed since the scan.` });
          continue;
        }
        let from = s - 1;
        const count = e - s + 1;
        // Do not leave a double blank line (or a trailing blank line) behind.
        const before = lines[from - 1];
        const after = lines[from + count];
        const atEnd = from + count >= lines.length - 1 && (after === undefined || after === "");
        if (before !== undefined && before.trim() === "" && (atEnd || (after !== undefined && after.trim() === ""))) {
          from -= 1;
          lines.splice(from, count + 1);
        } else {
          lines.splice(from, count);
        }
      }
      floor = start(f);
      changed = true;
      report.applied.push(f);
    }
    if (changed) {
      writeFileSync(abs, lines.join(eol));
      touched.add(file);
    }
  }

  // 3. Packages.
  for (const f of withFix.filter((f) => f.fix.type === "remove-dependency")) {
    const fix = f.fix as Extract<Fix, { type: "remove-dependency" }>;
    const abs = safePath(root, fix.manifest);
    if (!abs || !existsSync(abs)) {
      report.skipped.push({ finding: f, reason: `${fix.manifest} is no longer there.` });
      continue;
    }
    const text = readFileSync(abs, "utf8");
    const next = removeDependency(path.basename(fix.manifest), text, fix.name);
    if (next === null) {
      report.skipped.push({ finding: f, reason: `${fix.name} is no longer listed in ${fix.manifest}.` });
      continue;
    }
    writeFileSync(abs, next);
    touched.add(norm(fix.manifest));
    report.applied.push(f);
  }

  report.touched = [...touched].sort();
  return report;
}

/** Remove one package from a manifest. Returns null when it is not listed. */
export function removeDependency(manifest: string, text: string, name: string): string | null {
  if (manifest === "package.json") {
    const data = JSON.parse(text) as Record<string, unknown>;
    let found = false;
    for (const key of ["dependencies", "devDependencies", "optionalDependencies"]) {
      const deps = data[key] as Record<string, string> | undefined;
      if (deps && Object.prototype.hasOwnProperty.call(deps, name)) {
        delete deps[name];
        found = true;
      }
    }
    if (!found) return null;
    // Edit the text in place so the developer's formatting survives; check it against the parsed result.
    const edited = text.replace(/("(?:dependencies|devDependencies|optionalDependencies)"\s*:\s*\{)([^{}]*)(\})/g, (_all, open: string, body: string, close: string) =>
      open + removeJsonEntry(body, name) + close,
    );
    try {
      if (JSON.stringify(JSON.parse(edited)) === JSON.stringify(data)) return edited;
    } catch {
      /* fall through to a rewrite */
    }
    const indent = /^[ \t]+(?=")/m.exec(text)?.[0] ?? "  ";
    return JSON.stringify(data, null, indent) + (text.endsWith("\n") ? "\n" : "");
  }
  const want = pyName(name);
  if (manifest.endsWith(".txt")) {
    const lines = text.split("\n");
    const kept = lines.filter((l) => {
      const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(l);
      return !(m && !l.trim().startsWith("#") && !l.trim().startsWith("-") && pyName(m[1]!) === want);
    });
    return kept.length === lines.length ? null : kept.join("\n");
  }
  // pyproject.toml: PEP 621 arrays (`dependencies = [...]`, optional groups) and Poetry tables.
  let out = text;
  let found = false;
  out = out.replace(/((?:^|\n)\s*[\w-]*dependencies\s*=\s*\[)([\s\S]*?)(\])/g, (all, open: string, body: string, close: string) => {
    const items = body.split(/(?<=["'])\s*,/);
    const re = /^(\s*)(["'])([A-Za-z0-9][A-Za-z0-9._-]*)/;
    const keep = items.filter((it) => {
      const m = re.exec(it.replace(/^\s*#.*$/gm, ""));
      if (m && pyName(m[3]!) === want) {
        found = true;
        return false;
      }
      return true;
    });
    if (keep.length === items.length) return all;
    let joined = keep.join(",");
    if (/\n/.test(body) && !/,\s*$/.test(joined) && /,\s*$/.test(body)) joined = joined.replace(/(\s*)$/, ",$1");
    if (!/\n/.test(body)) joined = joined.replace(/^\s+/, "");
    return open + joined + close;
  });
  // Poetry: [tool.poetry.dependencies] name = "^1.0"
  out = out.replace(/(\[tool\.poetry\.(?:group\.[\w-]+\.)?(?:dev-)?dependencies\][^[]*)/g, (section: string) =>
    section
      .split("\n")
      .filter((l) => {
        const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*=/.exec(l);
        if (m && pyName(m[1]!) === want) {
          found = true;
          return false;
        }
        return true;
      })
      .join("\n"),
  );
  return found ? out : null;
}

/** Remove `"name": "..."` from the body of a flat JSON object, keeping the layout of the rest. */
function removeJsonEntry(body: string, name: string): string {
  const entries = [...body.matchAll(/"((?:[^"\\]|\\.)*)"\s*:\s*"(?:[^"\\]|\\.)*"/g)].map((m) => ({ key: m[1], start: m.index!, end: m.index! + m[0].length }));
  const i = entries.findIndex((e) => e.key === name);
  if (i < 0) return body;
  const e = entries[i]!;
  if (entries.length === 1) return "";
  if (i < entries.length - 1) return body.slice(0, e.start) + body.slice(entries[i + 1]!.start);
  return body.slice(0, entries[i - 1]!.end) + body.slice(e.end);
}

const pyName = (s: string) => s.toLowerCase().replace(/[-_.]+/g, "-");
const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "");
function safePath(root: string, rel: string): string | null {
  try {
    const r = resolveInside(root, rel);
    return r && r.rel !== "." ? r.abs : null;
  } catch {
    return null;
  }
}
