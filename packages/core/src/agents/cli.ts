import { spawn } from "node:child_process";
import { existsSync, symlinkSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { applyFromWorktree, changes, checkpoint, createWorktree, fileDiff, type FileChange } from "../git.ts";
import { isSecretFile, redact } from "../secrets.ts";
import { EventQueue } from "./queue.ts";
import type { AgentAdapter, AgentEvent, AgentRunContext, Detection } from "./types.ts";

/**
 * Any agent CLI the developer already uses (Claude Code, Codex, Gemini CLI,
 * Aider, OpenCode, or a custom command), under Workbench's control.
 *
 * How a run works:
 * 1. Workbench makes a throwaway git worktree of HEAD. Gitignored files such
 *    as .env are not in it, so the agent never sees the developer's secrets.
 * 2. The CLI runs there, non-interactively. If it supports pre-tool hooks,
 *    the hook routes each call through the Workbench policy too.
 * 3. Every changed file becomes a step card with its diff. Only the files
 *    the developer accepts are copied into the project, then committed as
 *    one checkpoint. The worktree is removed.
 */

export interface CliPreset {
  id: string;
  name: string;
  /** Executable name looked up on PATH. */
  bin: string;
  versionArgs: string[];
  /** Arguments for a non-interactive run of `task`. */
  args(task: string, hook: HookSetup | null): string[];
  /** Files to place in the worktree so the CLI calls the Workbench hook. */
  hookFiles?(hookCommand: string): Record<string, string>;
  hooks: boolean;
}

export interface HookSetup {
  /** Path to a settings file written for this run, when the CLI takes one by flag. */
  settingsPath?: string;
}

/** Settings that make Claude Code call `wb hook claude` before every tool. */
const claudeSettings = (hookCommand: string) =>
  JSON.stringify(
    { hooks: { PreToolUse: [{ matcher: ".*", hooks: [{ type: "command", command: `${hookCommand} claude` }] }] } },
    null,
    2,
  );

/** Gemini CLI reads hooks from .gemini/settings.json in the project. */
const geminiSettings = (hookCommand: string) =>
  JSON.stringify(
    { hooks: { BeforeTool: [{ matcher: ".*", hooks: [{ type: "command", command: `${hookCommand} gemini`, name: "workbench-gate" }] }] } },
    null,
    2,
  );

export const CLI_PRESETS: CliPreset[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    bin: "claude",
    versionArgs: ["--version"],
    hooks: true,
    // bypassPermissions is safe here only because the Workbench hook still gates every call
    // and the run happens in a throwaway worktree.
    args: (task, hook) => ["-p", task, "--permission-mode", hook ? "bypassPermissions" : "acceptEdits", ...(hook?.settingsPath ? ["--settings", hook.settingsPath] : [])],
    hookFiles: (cmd) => ({ ".workbench/claude-settings.json": claudeSettings(cmd) }),
  },
  {
    id: "codex",
    name: "Codex CLI",
    bin: "codex",
    versionArgs: ["--version"],
    hooks: false,
    // Codex's own sandbox keeps writes inside the worktree; Workbench reviews the diff.
    args: (task) => ["exec", "--sandbox", "workspace-write", "--skip-git-repo-check", task],
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    bin: "gemini",
    versionArgs: ["--version"],
    hooks: true,
    args: (task) => ["-p", task, "--approval-mode", "yolo"],
    hookFiles: (cmd) => ({ ".gemini/settings.json": geminiSettings(cmd) }),
  },
  {
    id: "aider",
    name: "Aider",
    bin: "aider",
    versionArgs: ["--version"],
    hooks: false,
    args: (task) => ["--message", task, "--yes-always", "--no-auto-commits", "--no-check-update"],
  },
  {
    id: "opencode",
    name: "OpenCode",
    bin: "opencode",
    versionArgs: ["--version"],
    hooks: false,
    args: (task) => ["run", task],
  },
];

/** A command the developer defines, e.g. `my-agent --prompt {task}`. */
export function customPreset(id: string, template: string): CliPreset {
  const parts = splitArgs(template);
  const bin = parts[0];
  if (!bin) throw new Error("custom agent command is empty");
  return {
    id,
    name: `Custom: ${bin}`,
    bin,
    versionArgs: ["--version"],
    hooks: false,
    args: (task) => {
      const rest = parts.slice(1).map((p) => p.replaceAll("{task}", task));
      return parts.slice(1).some((p) => p.includes("{task}")) ? rest : [...rest, task];
    },
  };
}

export interface CliAdapterOptions {
  /** Shell command that runs the Workbench CLI's hook entry, e.g. `"/usr/bin/node" "/path/wb.js" hook`. */
  hookCommand?: string;
  /** Kill the agent after this long. Default 30 minutes. */
  timeoutMs?: number;
}

/** Paths Workbench adds to the worktree; never offered as changes. */
const INTERNAL = [/^\.workbench\//, /^\.gemini\/settings\.json$/, /^node_modules$/, /^\.venv$/];

export class CliAgentAdapter implements AgentAdapter {
  readonly id: string;
  readonly name: string;
  readonly control: "tool+diff" | "diff";

  constructor(
    private preset: CliPreset,
    private opts: CliAdapterOptions = {},
  ) {
    this.id = preset.id;
    this.name = preset.name;
    this.control = preset.hooks && opts.hookCommand ? "tool+diff" : "diff";
  }

  async detect(): Promise<Detection> {
    const r = await runCapture(this.preset.bin, this.preset.versionArgs, process.cwd(), 10_000);
    if (r.code === 0) return { available: true, version: r.out.trim().split("\n")[0] };
    return { available: false, detail: r.code === 127 ? `${this.preset.bin} is not installed or not on PATH` : `${this.preset.bin} --version failed` };
  }

  run(task: string, ctx: AgentRunContext): AsyncIterable<AgentEvent> {
    const q = new EventQueue<AgentEvent>();
    void this.drive(task, ctx, q)
      .catch((e) => q.push({ type: "done", ok: false, summary: e instanceof Error ? e.message : String(e) }))
      .finally(() => q.close());
    return q;
  }

  private async drive(task: string, ctx: AgentRunContext, q: EventQueue<AgentEvent>): Promise<void> {
    const dirty = await changes(ctx.root);
    if (dirty.length > 0) {
      q.push({ type: "done", ok: false, summary: `The project has ${dirty.length} uncommitted change(s). Commit or stash them first.` });
      return;
    }

    const wt = await createWorktree(ctx.root);
    try {
      // Let the agent run tests and builds without reinstalling dependencies.
      for (const dep of ["node_modules", ".venv"]) {
        const src = path.join(ctx.root, dep);
        if (existsSync(src) && !existsSync(path.join(wt.dir, dep))) {
          try {
            symlinkSync(src, path.join(wt.dir, dep), "junction");
          } catch {
            /* optional */
          }
        }
      }

      let hook: HookSetup | null = null;
      if (this.preset.hooks && this.opts.hookCommand && this.preset.hookFiles) {
        hook = {};
        for (const [rel, body] of Object.entries(this.preset.hookFiles(this.opts.hookCommand))) {
          const abs = path.join(wt.dir, rel);
          await mkdir(path.dirname(abs), { recursive: true });
          await writeFile(abs, body);
          if (rel.endsWith("claude-settings.json")) hook.settingsPath = abs;
        }
      }

      q.push({ type: "text", text: `Running ${this.preset.name} in a sandbox copy of your project…` });
      const code = await runStreaming(this.preset.bin, this.preset.args(redact(ctx.instructions ? `${ctx.instructions}\n\nTask: ${task}` : task, ctx.vault), hook), wt.dir, this.opts.timeoutMs ?? 30 * 60_000, ctx, (stream, text) =>
        q.push({ type: "output", stream, text: redact(text, ctx.vault) }),
      );

      const proposed = (await changes(wt.dir)).filter((c) => !INTERNAL.some((r) => r.test(c.path)));
      if (proposed.length === 0) {
        q.push({ type: "done", ok: code === 0, summary: code === 0 ? "The agent finished without changing any files." : `The agent exited with code ${code} and changed nothing.` });
        return;
      }

      const accepted: FileChange[] = [];
      const edited = new Map<string, string>();
      for (const change of proposed) {
        if (isSecretFile(change.path)) {
          q.push({ type: "text", text: `Skipped ${change.path}: secrets files are never taken from an agent.` });
          continue;
        }
        const diff = await fileDiff(wt.dir, change);
        const content = change.kind === "deleted" ? undefined : await readFile(path.join(wt.dir, change.path), "utf8").catch(() => undefined);
        const r = await ctx.gate.check(
          { tool: "ApplyChange", input: { file_path: path.join(ctx.root, change.path), change: change.kind, diff, ...(content !== undefined && !content.includes("\0") ? { content } : {}) } },
          undefined,
          ctx.signal,
        );
        if (r.allowed) {
          accepted.push(change);
          if (typeof r.updatedInput?.content === "string") edited.set(change.path, r.updatedInput.content);
        }
      }

      for (const c of accepted) {
        const own = edited.get(c.path);
        if (own !== undefined) {
          const dest = path.join(ctx.root, c.path);
          await mkdir(path.dirname(dest), { recursive: true });
          await writeFile(dest, own);
        } else await applyFromWorktree(wt, ctx.root, c);
      }
      if (accepted.length > 0) {
        const sha = await checkpoint(ctx.root, {
          stepId: `${this.id}-${Date.now().toString(36)}`,
          title: `Workbench: ${firstLine(redact(task, ctx.vault))}`,
          body: `Agent: ${this.preset.name}\nAccepted ${accepted.length} of ${proposed.length} changed files.`,
          files: accepted.map((c) => c.path),
        });
        if (sha) q.push({ type: "checkpoint", sha, files: accepted.map((c) => c.path) });
      }
      q.push({
        type: "done",
        ok: code === 0,
        summary: `${this.preset.name} proposed ${proposed.length} file change(s); you accepted ${accepted.length}.`,
      });
    } finally {
      await wt.dispose();
    }
  }
}

function runStreaming(
  bin: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  ctx: AgentRunContext,
  onData: (stream: "stdout" | "stderr", text: string) => void,
): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { cwd, stdio: ["ignore", "pipe", "pipe"], shell: false });
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    const stop = () => child.kill("SIGTERM");
    ctx.signal?.addEventListener("abort", stop, { once: true });
    child.stdout.on("data", (b: Buffer) => onData("stdout", b.toString("utf8")));
    child.stderr.on("data", (b: Buffer) => onData("stderr", b.toString("utf8")));
    child.on("error", (e) => {
      onData("stderr", `Could not start ${bin}: ${e.message}\n`);
      clearTimeout(timer);
      resolve(127);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      ctx.signal?.removeEventListener("abort", stop);
      resolve(code ?? 1);
    });
  });
}

function runCapture(bin: string, args: string[], cwd: string, timeoutMs: number): Promise<{ code: number; out: string; error?: string }> {
  return new Promise((resolve) => {
    let out = "";
    const child = spawn(bin, args, { cwd, stdio: ["ignore", "pipe", "pipe"], shell: false });
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    child.stdout.on("data", (b: Buffer) => (out += b.toString("utf8")));
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: 127, out, error: e.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, out });
    });
  });
}

/** Split a command template on spaces, honouring simple quotes. */
export function splitArgs(s: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const m of s.matchAll(re)) out.push(m[1] ?? m[2] ?? m[3] ?? "");
  return out;
}

const firstLine = (s: string) => {
  const l = s.trim().split("\n")[0] ?? "";
  return l.length > 60 ? l.slice(0, 59) + "…" : l;
};
