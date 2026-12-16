import { evaluate } from "../policy.ts";
import type { GateDecision, ToolCall } from "../types.ts";

/**
 * Hook handlers that let external agent CLIs ask Workbench before each tool
 * call. The CLI runs `wb hook <agent>`; it reads the hook JSON on stdin and
 * prints the decision on stdout.
 *
 * These run inside a throwaway worktree (diff control), where file writes
 * cannot reach the project until the developer accepts them. So in headless
 * mode the hook allows writes and ordinary commands, and blocks only what is
 * denied outright or high risk (network, cloud, deletes).
 */

export function headlessDecision(call: ToolCall, root: string): { allow: boolean; reason: string } {
  const d: GateDecision = evaluate(call, { root });
  if (d.kind === "deny") return { allow: false, reason: `Workbench blocked this: ${d.reason}.` };
  if (d.kind === "ask" && d.risk === "high") {
    return { allow: false, reason: `Workbench blocked this in an unattended run: ${d.reason}. Leave this step for the developer.` };
  }
  return { allow: true, reason: d.reason };
}

/** Claude Code PreToolUse hook. Input: {tool_name, tool_input, cwd, ...}. */
export function claudeCodeHook(stdin: string, root?: string): string {
  const input = JSON.parse(stdin) as { tool_name?: string; tool_input?: Record<string, unknown>; cwd?: string };
  const r = headlessDecision({ tool: String(input.tool_name ?? ""), input: input.tool_input ?? {} }, root ?? input.cwd ?? process.cwd());
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: r.allow ? "allow" : "deny", permissionDecisionReason: r.reason },
  });
}

/** Gemini CLI tool names mapped to the gate's vocabulary. */
const GEMINI_TOOLS: Record<string, string> = {
  run_shell_command: "Bash",
  write_file: "Write",
  replace: "Edit",
  read_file: "Read",
  read_many_files: "Read",
  list_directory: "LS",
  glob: "Glob",
  search_file_content: "Grep",
  web_fetch: "WebFetch",
  google_web_search: "WebSearch",
  save_memory: "TodoWrite",
};

/** Gemini CLI BeforeTool hook. Input: {tool_name, tool_input, cwd, ...}. */
export function geminiHook(stdin: string, root?: string): string {
  const input = JSON.parse(stdin) as { tool_name?: string; tool_input?: Record<string, unknown>; cwd?: string };
  const name = String(input.tool_name ?? "");
  const raw = input.tool_input ?? {};
  const tool = GEMINI_TOOLS[name] ?? (name.startsWith("mcp_") ? `mcp__${name.slice(4)}` : name);
  const toolInput: Record<string, unknown> = { ...raw };
  if (typeof raw.absolute_path === "string") toolInput.file_path = raw.absolute_path;
  if (typeof raw.dir_path === "string" && toolInput.path === undefined) toolInput.path = raw.dir_path;
  const r = headlessDecision({ tool, input: toolInput }, root ?? input.cwd ?? process.cwd());
  return JSON.stringify(r.allow ? { decision: "allow" } : { decision: "deny", reason: r.reason });
}
