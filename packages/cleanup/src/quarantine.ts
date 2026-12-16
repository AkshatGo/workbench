import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { changes, checkpoint, createWorktree, git, head, redact } from "@workbench/core";
import { applyFixes, type FixReport } from "./fix.ts";
import { run } from "./run.ts";
import type { Finding } from "./types.ts";

/**
 * Cleanup never touches the developer's tree until it is proven safe: fixes are
 * applied on a branch in a separate worktree, the project's own tests and build
 * run there, and only a green result is merged (as one Workbench checkpoint, so
 * Undo works like any other step).
 */

export interface Check {
  name: string;
  bin: string;
  args: string[];
  /** Needed on Windows for npm/pnpm/yarn, which are .cmd files. The args are fixed, never user text. */
  shell?: boolean;
}

export interface CheckResult {
  name: string;
  command: string;
  ok: boolean;
  ms: number;
  /** The last lines of output, secrets redacted. */
  tail: string;
  /** The check also fails without the cleanup, so it does not block the merge. */
  failedBefore?: boolean;
}

export type QuarantineEvent =
  | { type: "applied"; report: FixReport }
  | { type: "check-start"; name: string; command: string }
  | { type: "check-done"; result: CheckResult }
  | { type: "baseline"; name: string };

export interface QuarantineResult {
  status: "merged" | "failed" | "nothing";
  /** The branch holding the cleanup. Deleted after a merge, kept after a failure so it can be inspected. */
  branch: string;
  sha?: string;
  report: FixReport;
  checks: CheckResult[];
  message: string;
}

export interface QuarantineOptions {
  /** Override the detected checks (tests use this). */
  checks?: Check[];
  onEvent?: (e: QuarantineEvent) => void;
  checkTimeoutMs?: number;
}

export async function quarantine(root: string, findings: Finding[], opts: QuarantineOptions = {}): Promise<QuarantineResult> {
  const pending = await changes(root);
  if (pending.length > 0) throw new Error(`Commit or stash your ${pending.length} uncommitted change${pending.length === 1 ? "" : "s"} first, so the cleanup can be undone on its own.`);
  const base = await head(root);
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");
  const branch = `workbench/cleanup-${stamp}`;
  const parent = mkdtempSync(path.join(tmpdir(), "workbench-clean-"));
  const dir = path.join(parent, "wt");
  await git(root, ["worktree", "add", "-q", "-b", branch, dir, base]);
  const links: string[] = [];
  const dispose = async (keepBranch: boolean) => {
    for (const l of links) safeUnlink(l);
    try {
      await git(root, ["worktree", "remove", "--force", dir]);
    } catch {
      /* already gone */
    }
    rmSync(parent, { recursive: true, force: true });
    if (!keepBranch) await git(root, ["branch", "-D", branch]).catch(() => undefined);
  };

  try {
    const report = applyFixes(dir, findings);
    opts.onEvent?.({ type: "applied", report });
    if (report.applied.length === 0) {
      await dispose(false);
      return { status: "nothing", branch, report, checks: [], message: "Nothing could be applied: the code changed since the scan. Scan again." };
    }
    const n = report.applied.length;
    const sha = await checkpoint(dir, {
      stepId: `cleanup-${stamp}`,
      title: `Cleanup: ${n} fix${n === 1 ? "" : "es"}`,
      body: report.applied.map((f) => `- ${f.title}`).join("\n"),
    });
    if (!sha) {
      await dispose(false);
      return { status: "nothing", branch, report, checks: [], message: "The fixes made no change." };
    }

    links.push(...linkDependencies(root, dir));
    const checks = opts.checks ?? detectChecks(root);
    const results: CheckResult[] = [];
    for (const c of checks) {
      opts.onEvent?.({ type: "check-start", name: c.name, command: commandText(c) });
      const r = await runCheck(c, dir, opts.checkTimeoutMs);
      results.push(r);
      opts.onEvent?.({ type: "check-done", result: r });
    }

    // A check that also fails without the cleanup is not the cleanup's fault.
    const failed = results.filter((r) => !r.ok);
    if (failed.length > 0) {
      const wt = await createWorktree(root);
      const baseLinks = linkDependencies(root, wt.dir);
      try {
        for (const r of failed) {
          opts.onEvent?.({ type: "baseline", name: r.name });
          const c = checks.find((c) => c.name === r.name)!;
          const before = await runCheck(c, wt.dir, opts.checkTimeoutMs);
          if (!before.ok) r.failedBefore = true;
        }
      } finally {
        for (const l of baseLinks) safeUnlink(l);
        await wt.dispose();
      }
    }

    const blocking = results.filter((r) => !r.ok && !r.failedBefore);
    if (blocking.length > 0) {
      await dispose(true);
      return {
        status: "failed",
        branch,
        sha,
        report,
        checks: results,
        message: `${blocking.map((r) => r.name).join(" and ")} failed after the cleanup, so nothing was merged. The attempt is on branch ${branch}.`,
      };
    }

    if ((await head(root)) !== base || (await changes(root)).length > 0) {
      await dispose(true);
      return { status: "failed", branch, sha, report, checks: results, message: `The project changed while checks ran, so nothing was merged. The cleanup passed and is on branch ${branch}.` };
    }
    await git(root, ["merge", "--ff-only", "-q", branch]);
    await dispose(false);
    const note = results.length === 0 ? " No tests or build were found to check it, so review the diff." : "";
    return { status: "merged", branch, sha, report, checks: results, message: `Cleaned ${n} item${n === 1 ? "" : "s"}. Undo it like any step.${note}` };
  } catch (e) {
    await dispose(true);
    throw e;
  }
}

/**
 * Run the project's own checks against HEAD in a throwaway worktree, so builds
 * and caches never touch the developer's tree. Used by Ship check.
 */
export async function runProjectChecks(root: string, opts: { checks?: Check[]; onEvent?: (e: QuarantineEvent) => void; checkTimeoutMs?: number } = {}): Promise<CheckResult[]> {
  const checks = opts.checks ?? detectChecks(root);
  if (checks.length === 0) return [];
  const wt = await createWorktree(root);
  const links = linkDependencies(root, wt.dir);
  try {
    const out: CheckResult[] = [];
    for (const c of checks) {
      opts.onEvent?.({ type: "check-start", name: c.name, command: commandText(c) });
      const r = await runCheck(c, wt.dir, opts.checkTimeoutMs);
      out.push(r);
      opts.onEvent?.({ type: "check-done", result: r });
    }
    return out;
  } finally {
    for (const l of links) safeUnlink(l);
    await wt.dispose();
  }
}

/** The project's own safety net: its test and build commands, JavaScript and Python. */
export function detectChecks(root: string): Check[] {
  const checks: Check[] = [];
  const win = process.platform === "win32";
  const pkgPath = path.join(root, "package.json");
  if (existsSync(pkgPath)) {
    let scripts: Record<string, string> = {};
    try {
      scripts = (JSON.parse(readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, string> }).scripts ?? {};
    } catch {
      /* unreadable package.json: no JS checks */
    }
    const pm = existsSync(path.join(root, "pnpm-lock.yaml")) ? "pnpm" : existsSync(path.join(root, "yarn.lock")) ? "yarn" : existsSync(path.join(root, "bun.lockb")) || existsSync(path.join(root, "bun.lock")) ? "bun" : "npm";
    for (const name of ["typecheck", "test", "build"]) {
      const s = scripts[name];
      if (!s || /no test specified/.test(s)) continue;
      checks.push({ name, bin: pm, args: ["run", name], shell: win });
    }
  }
  const files = topLevel(root);
  const isPy = ["pyproject.toml", "requirements.txt", "setup.py", "setup.cfg"].some((f) => files.includes(f));
  if (isPy) {
    const py = pythonFor(root);
    checks.push({ name: "compile", bin: py, args: ["-m", "compileall", "-q", "-x", "(^|[/\\\\])(\\.venv|venv|node_modules|\\.git)([/\\\\]|$)", "."] });
    const manifest = ["pyproject.toml", "requirements.txt", "requirements-dev.txt", "setup.cfg"].map((f) => safeRead(path.join(root, f))).join("\n");
    const usesPytest = /\bpytest\b/.test(manifest) || files.includes("pytest.ini") || files.includes("conftest.py") || existsSync(path.join(root, "tests", "conftest.py"));
    if (usesPytest) checks.push({ name: "pytest", bin: py, args: ["-m", "pytest", "-q"] });
    else if (files.includes("tests") || files.includes("test")) checks.push({ name: "unittest", bin: py, args: ["-m", "unittest", "discover", "-t", ".", "-s", files.includes("tests") ? "tests" : "test"] });
  }
  return checks;
}

function pythonFor(root: string): string {
  for (const venv of [".venv", "venv"]) {
    const p = process.platform === "win32" ? path.join(root, venv, "Scripts", "python.exe") : path.join(root, venv, "bin", "python");
    if (existsSync(p)) return p;
  }
  return process.platform === "win32" ? "python" : "python3";
}

/** The worktree has no installed packages: point it at the project's. Returns the links made. */
function linkDependencies(root: string, dir: string): string[] {
  const made: string[] = [];
  for (const d of ["node_modules"]) {
    const src = path.join(root, d);
    const dest = path.join(dir, d);
    if (existsSync(src) && !existsSync(dest)) {
      symlinkSync(src, dest, process.platform === "win32" ? "junction" : "dir");
      made.push(dest);
    }
  }
  return made;
}

async function runCheck(c: Check, cwd: string, timeoutMs = 10 * 60_000): Promise<CheckResult> {
  const t0 = Date.now();
  const env = { ...process.env, CI: "1", FORCE_COLOR: "0", NO_COLOR: "1" };
  const r = await run(c.bin, c.args, cwd, timeoutMs, env, c.shell ?? false);
  const out = `${r.stdout}\n${r.stderr}`.trim().split("\n").slice(-25).join("\n");
  return { name: c.name, command: commandText(c), ok: r.code === 0, ms: Date.now() - t0, tail: redact(r.missing ? `${c.bin} is not installed` : out) };
}

const commandText = (c: Check) => [path.basename(c.bin), ...c.args].join(" ");
function topLevel(root: string): string[] {
  try {
    return readdirSync(root);
  } catch {
    return [];
  }
}
function safeRead(p: string): string {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return "";
  }
}
function safeUnlink(p: string): void {
  try {
    if (lstatSync(p).isSymbolicLink() || process.platform === "win32") unlinkSync(p);
  } catch {
    /* gone */
  }
}
