import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { git } from "@workbench/core";
import type { ProjectContext } from "./project.ts";

/**
 * Env wiring. Secret values go to one gitignored file on this machine (and,
 * on request, to the host). Only key names go to .env.example, so the next
 * developer knows what to set. Workbench writes these files itself after the
 * developer accepts a card; agents are never allowed to.
 */

export function localEnvFile(ctx: Pick<ProjectContext, "framework" | "language">): string {
  return ctx.framework === "nextjs" ? ".env.local" : ".env";
}

export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(raw);
    if (!m) continue;
    let v = m[2]!.trim();
    if (/^"(.*)"$/.test(v)) v = v.slice(1, -1).replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    else if (/^'(.*)'$/.test(v)) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, "");
    out[m[1]!] = v;
  }
  return out;
}

const quote = (v: string) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;

export function readLocalEnv(root: string, file: string): Record<string, string> {
  try {
    return parseEnv(readFileSync(path.join(root, file), "utf8"));
  } catch {
    return {};
  }
}

/** Set keys in the local env file, keeping every other line as it was. The file is readable only by the developer. */
export function writeLocalEnv(root: string, file: string, values: Record<string, string>): void {
  const p = path.join(root, file);
  const lines = existsSync(p) ? readFileSync(p, "utf8").split(/\r?\n/) : [];
  const left = new Map(Object.entries(values));
  const next = lines.map((l) => {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(l);
    if (m && left.has(m[1]!)) {
      const v = left.get(m[1]!)!;
      left.delete(m[1]!);
      return `${m[1]}=${quote(v)}`;
    }
    return l;
  });
  while (next.length && next[next.length - 1] === "") next.pop();
  for (const [k, v] of left) next.push(`${k}=${quote(v)}`);
  writeFileSync(p, next.join("\n") + "\n", { mode: 0o600 });
  try {
    chmodSync(p, 0o600);
  } catch {
    /* Windows: ACLs, not modes */
  }
}

/** Add key names (no values) to .env.example. Returns true when the file changed. */
export function addToExample(root: string, keys: string[]): boolean {
  const p = path.join(root, ".env.example");
  const text = existsSync(p) ? readFileSync(p, "utf8") : "";
  const have = new Set(Object.keys(parseEnv(text)));
  const add = keys.filter((k) => !have.has(k));
  if (add.length === 0) return false;
  writeFileSync(p, (text && !text.endsWith("\n") ? text + "\n" : text) + add.map((k) => `${k}=`).join("\n") + "\n");
  return true;
}

/** Make sure git will never pick up the local env file. Returns true when .gitignore changed. */
export async function ensureIgnored(root: string, file: string): Promise<boolean> {
  const ignored = await git(root, ["check-ignore", "-q", file]).then(
    () => true,
    () => false,
  );
  if (ignored) return false;
  const p = path.join(root, ".gitignore");
  const text = existsSync(p) ? readFileSync(p, "utf8") : "";
  writeFileSync(p, (text && !text.endsWith("\n") ? text + "\n" : text) + `${file}\n`);
  return true;
}
