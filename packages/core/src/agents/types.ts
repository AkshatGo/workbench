import type { Gate } from "../gate.ts";
import type { SecretVault } from "../secrets.ts";
import type { StepCard } from "../types.ts";

/**
 * Workbench works with any coding agent. An adapter turns one agent (an SDK,
 * or a CLI the developer already uses) into a stream of events, and routes
 * every action it takes through the Workbench gate.
 *
 * Two levels of control, from strongest to most universal:
 * 1. "tool" control: the agent asks before each tool call (Claude Agent SDK,
 *    or CLIs with pre-tool hooks such as Claude Code and Gemini CLI).
 * 2. "diff" control: the agent works in a throwaway git worktree, and its
 *    result is reviewed file by file before anything lands in the project.
 *    Works with any CLI that edits files.
 * CLI adapters use both when the CLI supports hooks.
 */

export type AgentEvent =
  | { type: "text"; text: string }
  | { type: "output"; stream: "stdout" | "stderr"; text: string }
  | { type: "card"; card: StepCard }
  | { type: "cost"; usd: number }
  | { type: "checkpoint"; sha: string; files: string[] }
  | { type: "done"; ok: boolean; summary: string; costUsd?: number };

export interface AgentRunContext {
  /** Project root (a git repository). */
  root: string;
  gate: Gate;
  vault?: SecretVault;
  /** Stop the session when estimated spend passes this (SDK agents only). */
  budgetUsd?: number;
  model?: string;
  signal?: AbortSignal;
  /** Extra instructions for the agent (mode, project conventions). */
  instructions?: string;
}

export interface AgentInfo {
  id: string;
  name: string;
  control: "tool" | "diff" | "tool+diff";
}

export interface Detection {
  available: boolean;
  version?: string;
  detail?: string;
}

export interface AgentAdapter extends AgentInfo {
  detect(): Promise<Detection>;
  run(task: string, ctx: AgentRunContext): AsyncIterable<AgentEvent>;
}
