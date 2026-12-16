/** Shared types for the Workbench core. */

export type Risk = "low" | "medium" | "high";

/** What the gate decided about one tool call. */
export type GateDecision =
  /** Run without a card: read-only and safe. Still logged. */
  | { kind: "allow"; risk: Risk; reason: string; updatedInput?: Record<string, unknown> }
  /** Show a step card and wait for the developer. */
  | { kind: "ask"; risk: Risk; reason: string }
  /** Never run, whatever the developer or agent says. */
  | { kind: "deny"; risk: Risk; reason: string };

/** A tool call the agent wants to make, as the gate sees it. */
export interface ToolCall {
  tool: string;
  input: Record<string, unknown>;
}

export type CardStatus = "pending" | "accepted" | "rejected" | "denied" | "auto" | "self";

/** One step card: what the agent wants to do, shown before it happens. */
export interface StepCard {
  id: string;
  /** Short title, e.g. "Edit app/api/ask/route.ts". */
  title: string;
  /** What will happen, in one line. */
  what: string;
  tool: string;
  risk: Risk;
  /** Why the gate asked (or denied). */
  reason: string;
  /** Files this step touches, relative to the project root. */
  files: string[];
  /** Unified-style preview of the change, when there is one. */
  preview?: string;
  /**
   * The full text this step would write (new file content, or the replacement
   * block), so the developer can edit it before accepting. Absent when the
   * text contains a secret or the step is not a plain text write.
   */
  proposed?: string;
  /** Set when the step touches code the developer marked as theirs. */
  owned?: boolean;
  /** Pair mode: the kind of key step and an optional question about it. */
  keyStep?: KeyStep;
  question?: string;
  status: CardStatus;
  createdAt: string;
}

/** The developer's answer to a card. */
export type CardAnswer =
  | { kind: "accept" }
  | { kind: "reject"; note?: string }
  /** "I'll write it": the developer takes this step; the agent leaves it to them. */
  | { kind: "self"; note?: string }
  /** Accept with the developer's own edit of the input (e.g. the new file content). */
  | { kind: "edit"; input: Record<string, unknown> };

export type KeyStep = "auth" | "data model" | "prompt" | "payments" | "security" | "dependencies";

export type Mode = "pilot" | "pair" | "learn";

/** Anything that can show a card and return the developer's answer (CLI, desktop UI, tests). */
export interface Approver {
  review(card: StepCard, signal?: AbortSignal): Promise<CardAnswer>;
}
