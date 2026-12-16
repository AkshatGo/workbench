import { runCommand } from "@workbench/core";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  missing?: boolean;
}

/**
 * Run a program without a shell (cross-spawn handles Windows .cmd shims such as
 * npm and pnpm). Never throws: tools that fail become "skipped" notes.
 */
export async function run(bin: string, args: string[], cwd: string, timeoutMs = 180_000, env?: NodeJS.ProcessEnv): Promise<RunResult> {
  const r = await runCommand(bin, args, { cwd, timeoutMs, env: env ?? process.env });
  return { code: r.code, stdout: r.stdout, stderr: r.stderr, ...(r.missing ? { missing: true } : {}) };
}

/**
 * How to run a JS tool's CLI with Node. Inside the packaged desktop app,
 * process.execPath is the Electron binary: ELECTRON_RUN_AS_NODE makes it plain
 * Node, so developers need no Node install of their own for Cleanup.
 */
export function nodeRunner(base: NodeJS.ProcessEnv = process.env, versions: NodeJS.ProcessVersions = process.versions): { bin: string; env: NodeJS.ProcessEnv } {
  return versions.electron ? { bin: process.execPath, env: { ...base, ELECTRON_RUN_AS_NODE: "1" } } : { bin: process.execPath, env: base };
}

const require = createRequire(import.meta.url);

/** Absolute path of a JS tool's CLI entry, from Workbench's own dependencies. */
export function nodeTool(pkg: string, binName = pkg): string {
  // Not every package exports ./package.json: find it next to the resolved entry.
  let dir = path.dirname(require.resolve(pkg));
  while (!existsSync(path.join(dir, "package.json")) || readJson(path.join(dir, "package.json")).name !== pkg) {
    const up = path.dirname(dir);
    if (up === dir) throw new Error(`cannot find ${pkg}`);
    dir = up;
  }
  const pj = path.join(dir, "package.json");
  const meta = require(pj) as { bin?: string | Record<string, string> };
  const rel = typeof meta.bin === "string" ? meta.bin : meta.bin?.[binName];
  if (!rel) throw new Error(`${pkg} has no ${binName} binary`);
  return path.join(path.dirname(pj), rel);
}

/** Pinned versions of the Python analyzers, run through uv so the developer's environment is untouched. */
export const PY_TOOLS = { deptry: "deptry==0.25.1", vulture: "vulture==2.16" };

/** Run a Python tool: `uvx` first, then `python -m`. */
export async function pyTool(tool: keyof typeof PY_TOOLS, args: string[], cwd: string): Promise<RunResult & { via?: string }> {
  const env = { ...process.env };
  delete env.UV_NATIVE_TLS;
  const viaUv = await run("uvx", ["--quiet", PY_TOOLS[tool], ...args], cwd, 300_000, env);
  if (!viaUv.missing) return { ...viaUv, via: "uvx" };
  for (const py of ["python3", "python"]) {
    const r = await run(py, ["-m", tool, ...args], cwd);
    if (!r.missing && !/No module named/.test(r.stderr)) return { ...r, via: py };
  }
  return { code: 127, stdout: "", stderr: `${tool} needs uv (https://docs.astral.sh/uv/) or \`pip install ${tool}\``, missing: true };
}

const readJson = (p: string): { name?: string } => {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return {};
  }
};
