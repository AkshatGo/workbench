import { execFile } from "node:child_process";
import { mkdtemp, rm, mkdir, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Git is Workbench's undo button: every accepted step is a commit with a
 * `Workbench-Step` trailer, and rolling back is a `git revert`, so history is
 * never rewritten.
 *
 * All calls use execFile (no shell), so file names are never interpreted.
 */

export class GitError extends Error {
  constructor(message: string, readonly stderr: string) {
    super(message);
  }
}

const IDENTITY = ["-c", "user.name=Workbench", "-c", "user.email=workbench@localhost"];

export function git(cwd: string, args: string[], opts: { identity?: boolean } = {}): Promise<string> {
  const full = opts.identity ? [...IDENTITY, ...args] : args;
  return new Promise((resolve, reject) => {
    execFile("git", full, { cwd, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (err, stdout, stderr) => {
      if (err) reject(new GitError(`git ${args[0]} failed: ${stderr.trim() || err.message}`, stderr));
      else resolve(stdout);
    });
  });
}

export async function isRepo(dir: string): Promise<boolean> {
  try {
    return (await git(dir, ["rev-parse", "--is-inside-work-tree"])).trim() === "true";
  } catch {
    return false;
  }
}

export async function repoRoot(dir: string): Promise<string> {
  return (await git(dir, ["rev-parse", "--show-toplevel"])).trim();
}

export async function initRepo(dir: string): Promise<void> {
  await git(dir, ["init", "-q"]);
  if (!(await hasCommits(dir))) {
    await git(dir, ["add", "-A"]);
    await git(dir, ["commit", "-q", "--allow-empty", "-m", "Initial commit (Workbench)"], { identity: await needsIdentity(dir) });
  }
}

export async function hasCommits(dir: string): Promise<boolean> {
  try {
    await git(dir, ["rev-parse", "--verify", "HEAD"]);
    return true;
  } catch {
    return false;
  }
}

async function needsIdentity(dir: string): Promise<boolean> {
  try {
    await git(dir, ["config", "user.email"]);
    return false;
  } catch {
    return true;
  }
}

export async function head(dir: string): Promise<string> {
  return (await git(dir, ["rev-parse", "HEAD"])).trim();
}

export type ChangeKind = "added" | "modified" | "deleted" | "renamed";
export interface FileChange {
  path: string;
  kind: ChangeKind;
}

/** Working-tree changes against HEAD, untracked files included. */
export async function changes(dir: string): Promise<FileChange[]> {
  const out = await git(dir, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  const parts = out.split("\0").filter(Boolean);
  const result: FileChange[] = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!;
    const code = entry.slice(0, 2);
    const file = entry.slice(3);
    if (code.includes("R")) {
      i++; // the source path follows a rename
      result.push({ path: file, kind: "renamed" });
    } else if (code === "??" || code.includes("A")) result.push({ path: file, kind: "added" });
    else if (code.includes("D")) result.push({ path: file, kind: "deleted" });
    else result.push({ path: file, kind: "modified" });
  }
  return result;
}

/** A unified diff for one file against HEAD, new files included. */
export async function fileDiff(dir: string, change: FileChange): Promise<string> {
  if (change.kind === "added") {
    return new Promise((resolve) => {
      execFile("git", ["diff", "--no-color", "--no-index", "--", "/dev/null", change.path], { cwd: dir, maxBuffer: 16 * 1024 * 1024 }, (_e, stdout) => resolve(stdout));
    });
  }
  return git(dir, ["diff", "--no-color", "HEAD", "--", change.path]);
}

export const STEP_TRAILER = "Workbench-Step";

/** Commit the given files (or everything) as one accepted step. Returns the commit sha, or null if nothing changed. */
export async function checkpoint(dir: string, opts: { stepId: string; title: string; files?: string[]; body?: string }): Promise<string | null> {
  if (opts.files && opts.files.length > 0) await git(dir, ["add", "-A", "--", ...opts.files]);
  else await git(dir, ["add", "-A"]);
  const staged = (await git(dir, ["diff", "--cached", "--name-only"])).trim();
  if (!staged) return null;
  const message = `${opts.title}\n\n${opts.body ? opts.body + "\n\n" : ""}${STEP_TRAILER}: ${opts.stepId}`;
  await git(dir, ["commit", "-q", "-m", message], { identity: await needsIdentity(dir) });
  return head(dir);
}

export interface Checkpoint {
  sha: string;
  stepId: string;
  title: string;
  date: string;
}

export async function listCheckpoints(dir: string, limit = 50): Promise<Checkpoint[]> {
  if (!(await hasCommits(dir))) return [];
  const out = await git(dir, [
    "log",
    `-n${limit}`,
    `--grep=^${STEP_TRAILER}: `,
    `--format=%H%x1f%s%x1f%cI%x1f%(trailers:key=${STEP_TRAILER},valueonly,separator=)%x1e`,
  ]);
  return out
    .split("\x1e")
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [sha = "", title = "", date = "", stepId = ""] = r.split("\x1f");
      return { sha, title, date, stepId: stepId.trim() };
    });
}

/** Undo a step by adding a revert commit. History is never rewritten. */
export async function rollback(dir: string, sha: string): Promise<string> {
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) throw new GitError("not a commit id", "");
  await git(dir, ["revert", "--no-edit", sha], { identity: await needsIdentity(dir) });
  return head(dir);
}

/** A throwaway copy of HEAD for an external agent to work in. */
export interface Worktree {
  dir: string;
  base: string;
  dispose(): Promise<void>;
}

export async function createWorktree(repo: string): Promise<Worktree> {
  const base = await head(repo);
  const parent = await mkdtemp(path.join(tmpdir(), "workbench-wt-"));
  const dir = path.join(parent, "wt");
  await git(repo, ["worktree", "add", "--detach", "-q", dir, base]);
  return {
    dir,
    base,
    async dispose() {
      try {
        await git(repo, ["worktree", "remove", "--force", dir]);
      } finally {
        await rm(parent, { recursive: true, force: true });
      }
    },
  };
}

/** Copy one accepted file from a worktree into the project (or delete it there). */
export async function applyFromWorktree(wt: Worktree, repo: string, change: FileChange): Promise<void> {
  const dest = path.join(repo, change.path);
  if (change.kind === "deleted") {
    await rm(dest, { force: true });
    return;
  }
  await mkdir(path.dirname(dest), { recursive: true });
  await copyFile(path.join(wt.dir, change.path), dest);
}
