import type { CheckResult, QuarantineResult, StepCard, UiEvent } from "../shared/api.ts";

/** Everything the workspace shows about the running (or last) session. */
export interface SessionState {
  running: boolean;
  task: string | null;
  /** Cards waiting for an answer, oldest first. */
  pending: StepCard[];
  /** Cards already decided, newest first. */
  history: StepCard[];
  /** Agent narration and CLI output, for the drawer. */
  log: { kind: "say" | "out" | "err" | "sys"; text: string }[];
  /** The agent's latest plain-language explanation. */
  said: string | null;
  costUsd: number;
  result: { ok: boolean; summary: string } | null;
  checkpoints: { sha: string; files: string[] }[];
}

export const initialSession: SessionState = {
  running: false,
  task: null,
  pending: [],
  history: [],
  log: [],
  said: null,
  costUsd: 0,
  result: null,
  checkpoints: [],
};

const MAX_LOG = 2000;

export function sessionReducer(s: SessionState, e: UiEvent | { type: "reset" }): SessionState {
  switch (e.type) {
    case "reset":
      return initialSession;
    case "started":
      return { ...initialSession, running: true, task: e.task, log: [{ kind: "sys", text: `Started: ${e.task}` }] };
    case "card":
      return s.pending.some((c) => c.id === e.card.id) ? s : { ...s, pending: [...s.pending, e.card] };
    case "decided":
      return {
        ...s,
        pending: s.pending.filter((c) => c.id !== e.card.id),
        history: [e.card, ...s.history.filter((c) => c.id !== e.card.id)],
      };
    case "text":
      return { ...s, said: e.text, log: trim([...s.log, { kind: "say", text: e.text }]) };
    case "output":
      return { ...s, log: trim([...s.log, { kind: e.stream === "stderr" ? "err" : "out", text: e.text }]) };
    case "cost":
      return { ...s, costUsd: e.usd };
    case "checkpoint":
      return { ...s, checkpoints: [...s.checkpoints, { sha: e.sha, files: e.files }] };
    case "done":
      return {
        ...s,
        running: false,
        pending: [],
        result: { ok: e.ok, summary: e.summary },
        costUsd: e.costUsd ?? s.costUsd,
        log: trim([...s.log, { kind: "sys", text: e.summary }]),
      };
    case "error":
      return { ...s, running: false, pending: [], result: { ok: false, summary: e.message }, log: trim([...s.log, { kind: "err", text: e.message }]) };
    case "infra":
      return { ...s, log: trim([...s.log, { kind: e.ok ? "sys" : "err", text: e.summary }]) };
    case "clean":
    case "ship":
    case "ship-check":
    case "deploy":
    case "warm":
    case "update":
    case "account":
      return s;
  }
}

/** A cleanup being checked on its branch: what was applied and how each check went. */
export interface CleanRun {
  running: boolean;
  applied: number | null;
  skipped: { title: string; reason: string }[];
  checks: { name: string; command: string; state: "running" | "passed" | "failed" | "failed-before"; ms?: number; tail?: string }[];
  result: QuarantineResult | null;
}

export const initialClean: CleanRun = { running: false, applied: null, skipped: [], checks: [], result: null };

export function cleanReducer(s: CleanRun, e: UiEvent | { type: "clean-start" } | { type: "clean-reset" }): CleanRun {
  if (e.type === "clean-start") return { ...initialClean, running: true };
  if (e.type === "clean-reset") return initialClean;
  if (e.type !== "clean") return s;
  const state = (r: CheckResult) => (r.ok ? "passed" : r.failedBefore ? "failed-before" : "failed") as CleanRun["checks"][number]["state"];
  switch (e.phase) {
    case "applied":
      return { ...s, running: true, applied: e.applied, skipped: e.skipped };
    case "check-start":
      return { ...s, checks: [...s.checks, { name: e.name, command: e.command, state: "running" }] };
    case "check-done":
      return { ...s, checks: s.checks.map((c) => (c.name === e.result.name && c.state === "running" ? { ...c, state: state(e.result), ms: e.result.ms, tail: e.result.tail } : c)) };
    case "baseline":
      return s;
    case "done":
      return { ...s, running: false, result: e.result, checks: s.checks.map((c) => ({ ...c, state: state(e.result.checks.find((r) => r.name === c.name) ?? { name: c.name, command: c.command, ok: c.state === "passed", ms: 0, tail: "" }) })) };
  }
}

const trim = <T,>(xs: T[]) => (xs.length > MAX_LOG ? xs.slice(-MAX_LOG) : xs);

export function themeFor(setting: "paper" | "ink" | "system", prefersDark: boolean): "paper" | "ink" {
  return setting === "system" ? (prefersDark ? "ink" : "paper") : setting;
}
