import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AgentAdapter, AgentEvent } from "./agents/types.ts";
import { Gate, type GateEvent } from "./gate.ts";
import { head } from "./git.ts";
import { Ledger, workbenchDir } from "./ledger.ts";
import { OwnerStore } from "./owners.ts";
import { evaluate } from "./policy.ts";
import type { SecretVault } from "./secrets.ts";
import type { Approver, CardAnswer, GateDecision, KeyStep, Mode, StepCard, ToolCall } from "./types.ts";

/**
 * A working session: one agent, one task, one mode. It wires the gate to the
 * developer's choices (mode, ownership, budget) and keeps the record that the
 * timeline and Recap read.
 */

export const MODE_INSTRUCTIONS: Record<Mode, string> = {
  pilot: "Mode: Pilot. The developer wants speed. Explain each step in at most two short sentences.",
  pair: "Mode: Pair. Explain each step in two or three sentences, naming the design choice you made and one alternative. The developer may answer a short question on key steps (auth, data model, prompts).",
  learn:
    "Mode: Learn. The developer wants to write the important parts. For design decisions (data model, auth rules, prompt wording, core algorithms), do not write the code: leave a stub with a comment starting `WORKBENCH: your turn —` that says what is needed and gives one hint. Write the routine glue yourself.",
};

const KEY_STEPS: Array<[RegExp, KeyStep, string]> = [
  [/(^|\/)(auth|login|session|middleware|permissions?|rbac)[^/]*(\/|\.|$)/i, "auth", "Who can reach this code, and what stops everyone else?"],
  [/(schema|models?|migrations?|alembic|prisma|entities)(\/|\.|$)/i, "data model", "What does this data model store, and what would break if a field changed later?"],
  [/(prompts?|system[-_]?prompt|llm|agent|rag)[^/]*(\/|\.|$)/i, "prompt", "What should the model do when the input is off-topic or empty?"],
  [/(payment|billing|checkout|stripe|razorpay)/i, "payments", "What happens if the payment succeeds but this code fails right after?"],
  [/(^|\/)(package\.json|pyproject\.toml|requirements[^/]*\.txt|uv\.lock|package-lock\.json)$/i, "dependencies", "Why this package, and what does it cost in install size or risk?"],
];

export function keyStepOf(files: string[]): { keyStep: KeyStep; question: string } | null {
  for (const f of files) for (const [re, keyStep, question] of KEY_STEPS) if (re.test(f)) return { keyStep, question };
  return null;
}

export type SessionEvent =
  | AgentEvent
  | { type: "decided"; card: StepCard }
  | { type: "started"; sessionId: string; agent: string; mode: Mode; task: string };

export interface SessionRecord {
  id: string;
  task: string;
  agent: string;
  mode: Mode;
  startedAt: string;
  endedAt?: string;
  ok?: boolean;
  summary?: string;
  costUsd: number;
  cards: StepCard[];
  checkpoints: { sha: string; files: string[] }[];
  /** Pair-mode answers, kept for the Recap. */
  answers: { cardId: string; question: string; answer: string }[];
  /** HEAD when the session started, so the Recap can show what changed since. */
  startSha?: string;
}

export interface SessionOptions {
  root: string;
  agent: AgentAdapter;
  mode: Mode;
  approver: Approver;
  vault?: SecretVault;
  budgetUsd?: number;
  model?: string;
  owners?: OwnerStore;
  signal?: AbortSignal;
  /** Pair-mode questions: off in Sprint mode, or when the developer turned them off. Default on. */
  questions?: boolean;
  /** Concepts the developer has already shown they understand: their key-step questions are skipped. */
  ledger?: Ledger;
}

export class Session {
  readonly record: SessionRecord;
  private owners: OwnerStore;

  constructor(
    readonly task: string,
    private opts: SessionOptions,
  ) {
    this.owners = opts.owners ?? new OwnerStore(opts.root);
    this.record = {
      id: randomUUID(),
      task,
      agent: opts.agent.id,
      mode: opts.mode,
      startedAt: new Date().toISOString(),
      costUsd: 0,
      cards: [],
      checkpoints: [],
      answers: [],
    };
  }

  /** Record the developer's answer to a Pair-mode question. */
  answerQuestion(cardId: string, answer: string): void {
    const card = this.record.cards.find((c) => c.id === cardId);
    if (card?.question && answer.trim()) this.record.answers.push({ cardId, question: card.question, answer: answer.trim() });
  }

  policy(call: ToolCall): GateDecision {
    const d = evaluate(call, { root: this.opts.root });
    if (d.kind === "deny") return d;
    const files = touchedFiles(call, this.opts.root);
    if (files.some((f) => this.owners.isMine(f)) && isWrite(call.tool)) {
      return { kind: "ask", risk: "high", reason: "touches code you marked as yours" };
    }
    return d;
  }

  async *run(): AsyncGenerator<SessionEvent> {
    const { mode } = this.opts;
    const decided: SessionEvent[] = [];
    const gate = new Gate({
      root: this.opts.root,
      approver: this.opts.approver,
      vault: this.opts.vault,
      policy: (c) => this.policy(c),
      decorate: (card) => {
        card.owned = card.files.some((f) => this.owners.isMine(f));
        if (mode === "pair" && this.opts.questions !== false) {
          const k = keyStepOf(card.files);
          if (k && !this.opts.ledger?.mastered(k.keyStep)) Object.assign(card, k);
        }
      },
      autoAccept: (card) => mode === "pilot" && card.risk === "low" && !card.owned && isWrite(card.tool),
      onEvent: (e: GateEvent) => {
        if (e.type === "card" && !this.record.cards.includes(e.card)) this.record.cards.push(e.card);
        if (e.type === "decided") {
          if (!this.record.cards.includes(e.card)) this.record.cards.push(e.card);
          decided.push({ type: "decided", card: e.card });
        }
      },
    });

    this.record.startSha = await head(this.opts.root).catch(() => undefined);
    yield { type: "started", sessionId: this.record.id, agent: this.opts.agent.id, mode, task: this.task };
    for await (const e of this.opts.agent.run(this.task, {
      root: this.opts.root,
      gate,
      vault: this.opts.vault,
      budgetUsd: this.opts.budgetUsd,
      model: this.opts.model,
      signal: this.opts.signal,
      instructions: MODE_INSTRUCTIONS[mode],
    })) {
      while (decided.length) yield decided.shift()!;
      if (e.type === "cost") this.record.costUsd = e.usd;
      if (e.type === "checkpoint") this.record.checkpoints.push({ sha: e.sha, files: e.files });
      if (e.type === "done") {
        this.record.endedAt = new Date().toISOString();
        this.record.ok = e.ok;
        this.record.summary = e.summary;
        if (e.costUsd !== undefined) this.record.costUsd = e.costUsd;
        saveSessionRecord(this.opts.root, this.record);
      }
      yield e;
    }
    while (decided.length) yield decided.shift()!;
  }
}

const WRITE = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit", "ApplyChange"]);
const isWrite = (tool: string) => WRITE.has(tool);

function touchedFiles(call: ToolCall, root: string): string[] {
  const p = call.input.file_path ?? call.input.notebook_path;
  if (typeof p !== "string") return [];
  const norm = p.replace(/\\/g, "/");
  const r = root.replace(/\\/g, "/").replace(/\/$/, "");
  return [norm.startsWith(r + "/") ? norm.slice(r.length + 1) : norm];
}

/**
 * An approver that waits for an answer from somewhere else: the desktop UI,
 * an MCP client, a web view. `review` parks the card; `answer` releases it.
 */
export class PendingApprover implements Approver {
  private waiting = new Map<string, { card: StepCard; resolve: (a: CardAnswer) => void }>();

  constructor(private onCard: (card: StepCard) => void) {}

  review(card: StepCard, signal?: AbortSignal): Promise<CardAnswer> {
    return new Promise((resolve) => {
      this.waiting.set(card.id, { card, resolve });
      signal?.addEventListener("abort", () => this.answer(card.id, { kind: "reject", note: "Session stopped." }), { once: true });
      this.onCard(card);
    });
  }

  answer(cardId: string, a: CardAnswer): boolean {
    const w = this.waiting.get(cardId);
    if (!w) return false;
    this.waiting.delete(cardId);
    w.resolve(a);
    return true;
  }

  pending(): StepCard[] {
    return [...this.waiting.values()].map((w) => w.card);
  }

  /** Reject everything still waiting (window closed, session stopped). */
  rejectAll(note: string): void {
    for (const id of [...this.waiting.keys()]) this.answer(id, { kind: "reject", note });
  }
}

/** Finished sessions, newest first, for the Recap. Kept inside .git. */
export function saveSessionRecord(root: string, record: SessionRecord): void {
  const dir = path.join(workbenchDir(root), "sessions");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${record.id}.json`), JSON.stringify(record, null, 2) + "\n");
}

export function listSessionRecords(root: string, limit = 20): SessionRecord[] {
  const dir = path.join(workbenchDir(root), "sessions");
  if (!existsSync(dir)) return [];
  const out: SessionRecord[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
    try {
      out.push(JSON.parse(readFileSync(path.join(dir, f), "utf8")) as SessionRecord);
    } catch {
      /* a broken record is skipped */
    }
  }
  return out.sort((a, b) => (b.endedAt ?? b.startedAt).localeCompare(a.endedAt ?? a.startedAt)).slice(0, limit);
}
