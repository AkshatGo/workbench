import type { ChildProcess, SpawnOptions } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import crossSpawn from "cross-spawn";

/**
 * Starting programs the same way on every OS. On Windows most developer tools
 * (npm, npx, pnpm, claude, codex, gemini) are `.cmd` shims, which Node refuses to
 * start without a shell. cross-spawn finds them through PATHEXT and escapes every
 * argument for cmd.exe, so a task like `fix "a & b"` stays one argument and never
 * becomes a second command.
 */
export function spawnCommand(bin: string, args: string[], opts: SpawnOptions = {}): ChildProcess {
  return crossSpawn(bin, args, { windowsHide: true, ...opts, shell: false });
}

export interface RunOutput {
  code: number;
  stdout: string;
  stderr: string;
  /** The program is not installed or not on PATH. */
  missing?: boolean;
  timedOut?: boolean;
}

/** Run a program to completion. Never throws. */
export function runCommand(
  bin: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal; onData?: (stream: "stdout" | "stderr", text: string) => void } = {},
): Promise<RunOutput> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let child: ChildProcess;
    try {
      child = spawnCommand(bin, args, { cwd: opts.cwd, env: opts.env ?? process.env, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      return resolve({ code: 127, stdout, stderr: (e as Error).message, missing: true });
    }
    const timer = opts.timeoutMs ? setTimeout(() => ((timedOut = true), child.kill()), opts.timeoutMs) : null;
    const stop = () => child.kill();
    opts.signal?.addEventListener("abort", stop, { once: true });
    child.stdout?.on("data", (b: Buffer) => {
      const t = b.toString("utf8");
      stdout += t;
      opts.onData?.("stdout", t);
    });
    child.stderr?.on("data", (b: Buffer) => {
      const t = b.toString("utf8");
      stderr += t;
      opts.onData?.("stderr", t);
    });
    child.on("error", (e: NodeJS.ErrnoException) => {
      if (timer) clearTimeout(timer);
      resolve({ code: 127, stdout, stderr: stderr || e.message, missing: e.code === "ENOENT" });
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", stop);
      // cmd.exe reports a missing program as exit code 9009 instead of ENOENT.
      const missing = process.platform === "win32" && code === 9009;
      resolve({ code: code ?? 1, stdout, stderr, ...(missing ? { missing } : {}), ...(timedOut ? { timedOut } : {}) });
    });
  });
}

export interface PathLookup {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  isFile?: (p: string) => boolean;
}

/** Where a program lives on PATH, honouring PATHEXT on Windows. Null when absent. */
export function findOnPath(bin: string, opts: PathLookup = {}): string | null {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const isFile = opts.isFile ?? defaultIsFile;
  const p = platform === "win32" ? path.win32 : path.posix;
  const sep = platform === "win32" ? ";" : ":";
  const pathVar = (platform === "win32" ? (env.Path ?? env.PATH ?? env.path) : env.PATH) ?? "";
  const exts = platform === "win32" ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""];
  const hasExt = platform === "win32" && exts.some((e) => bin.toLowerCase().endsWith(e.toLowerCase()));
  if (bin.includes("/") || (platform === "win32" && bin.includes("\\"))) {
    for (const e of hasExt ? [""] : exts) if (isFile(bin + e)) return bin + e;
    return null;
  }
  for (const dir of pathVar.split(sep).filter(Boolean)) {
    const clean = dir.replace(/^"(.*)"$/, "$1");
    for (const e of hasExt ? [""] : exts) {
      const full = p.join(clean, bin + e.toLowerCase());
      if (isFile(full)) return full;
      if (e && isFile(p.join(clean, bin + e))) return p.join(clean, bin + e);
    }
  }
  return null;
}

/**
 * Windows ships `python.exe` and `python3.exe` stubs that open the Microsoft
 * Store instead of running Python. They live under WindowsApps.
 */
export function isStoreStub(resolved: string | null): boolean {
  return !!resolved && /[\\/]Microsoft[\\/]WindowsApps[\\/]/i.test(resolved);
}

const defaultIsFile = (p: string) => {
  try {
    return existsSync(p) && statSync(p).isFile();
  } catch {
    return false;
  }
};
