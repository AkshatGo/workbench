import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { evaluate } from "./policy.ts";
import { resolveInside } from "./paths.ts";
import { redact, type SecretVault } from "./secrets.ts";
import { lineDiff } from "./diff.ts";
import type { Approver, GateDecision, StepCard, ToolCall } from "./types.ts";

/**
 * The gate every agent action goes through, whatever agent produced it.
 * Policy decides allow / ask / deny; "ask" becomes a step card the
 * developer answers. Every call, allowed or not, is recorded.
 */

export type GateEvent =
  | { type: "card"; card: StepCard }
  | { type: "decided"; card: StepCard };

export interface GateResult {
  allowed: boolean;
  card: StepCard;
  /** Input to run instead of the agent's, when the gate rewrote it. */
  updatedInput?: Record<string, unknown>;
  /** Message for the agent when the call is refused. */
  message?: string;
}

export interface GateOptions {
  root: string;
  approver: Approver;
  vault?: SecretVault;
  onEvent?: (e: GateEvent) => void;
  /** Override the policy (tests, stricter modes, ownership). */
  policy?: (call: ToolCall) => GateDecision;
  /** Add mode-specific details to a card before it is shown (key step, question). */
  decorate?: (card: StepCard, call: ToolCall) => void;
  /** Accept a card without asking (Pilot mode, low risk). It is still recorded and checkpointed. */
  autoAccept?: (card: StepCard, call: ToolCall) => boolean;
}

export class Gate {
  readonly history: StepCard[] = [];
  private byToolUseId = new Map<string, Promise<GateResult>>();

  constructor(private opts: GateOptions) {}

  /**
   * Check one call. When the same tool-use id is checked twice (an SDK hook and
   * its permission callback can both fire), the first answer is reused so the
   * developer never sees a card twice.
   */
  check(call: ToolCall, toolUseId?: string, signal?: AbortSignal): Promise<GateResult> {
    if (toolUseId) {
      const seen = this.byToolUseId.get(toolUseId);
      if (seen) return seen;
      const p = this.run(call, signal);
      this.byToolUseId.set(toolUseId, p);
      return p;
    }
    return this.run(call, signal);
  }

  private async run(call: ToolCall, signal?: AbortSignal): Promise<GateResult> {
    const decision = (this.opts.policy ?? ((c) => evaluate(c, { root: this.opts.root })))(call);
    const card = this.makeCard(call, decision);
    this.history.push(card);

    if (decision.kind === "deny") {
      card.status = "denied";
      this.opts.onEvent?.({ type: "decided", card });
      return { allowed: false, card, message: `Workbench blocked this: ${decision.reason}.` };
    }
    if (decision.kind === "allow") {
      card.status = "auto";
      this.opts.onEvent?.({ type: "decided", card });
      return { allowed: true, card, updatedInput: decision.updatedInput };
    }

    this.opts.decorate?.(card, call);
    if (this.opts.autoAccept?.(card, call)) {
      card.status = "auto";
      this.opts.onEvent?.({ type: "decided", card });
      return { allowed: true, card };
    }
    this.opts.onEvent?.({ type: "card", card });
    const answer = await this.opts.approver.review(card, signal);
    const note = "note" in answer && answer.note ? ` The developer said: ${answer.note}` : "";
    switch (answer.kind) {
      case "accept":
        card.status = "accepted";
        this.opts.onEvent?.({ type: "decided", card });
        return { allowed: true, card };
      case "edit":
        card.status = "accepted";
        this.opts.onEvent?.({ type: "decided", card });
        return { allowed: true, card, updatedInput: { ...call.input, ...answer.input } };
      case "self":
        card.status = "self";
        this.opts.onEvent?.({ type: "decided", card });
        return {
          allowed: false,
          card,
          message: `The developer will write this step themselves. Do not attempt it again. If it helps, leave a short stub comment saying what is needed, then continue with the other steps.${note}`,
        };
      default:
        card.status = "rejected";
        this.opts.onEvent?.({ type: "decided", card });
        return { allowed: false, card, message: `The developer rejected this step.${note}` };
    }
  }

  private makeCard(call: ToolCall, d: GateDecision): StepCard {
    const { title, what, files, preview } = describe(call, this.opts.root);
    return {
      id: randomUUID().slice(0, 8),
      title: redact(title, this.opts.vault),
      what: redact(what, this.opts.vault),
      tool: call.tool,
      risk: d.risk,
      reason: d.reason,
      files,
      preview: preview === undefined ? undefined : redact(preview, this.opts.vault),
      proposed: editableText(call, this.opts.vault),
      status: "pending",
      createdAt: new Date().toISOString(),
    };
  }
}

const MAX_PREVIEW_BYTES = 256 * 1024;

/** Turn a raw tool call into words and a preview a developer can judge. */
export function describe(call: ToolCall, root: string): { title: string; what: string; files: string[]; preview?: string } {
  const i = call.input;
  const filePath = typeof i.file_path === "string" ? i.file_path : typeof i.notebook_path === "string" ? i.notebook_path : undefined;
  const rel = filePath ? relOrRaw(root, filePath) : undefined;

  switch (call.tool) {
    case "Write": {
      const content = String(i.content ?? "");
      const before = rel ? readIfSmall(root, filePath!) : null;
      return {
        title: `${before === null ? "Create" : "Rewrite"} ${rel}`,
        what: before === null ? `Create a new file (${countLines(content)} lines)` : `Replace the whole file`,
        files: rel ? [rel] : [],
        preview: lineDiff(before ?? "", content, rel ?? "file"),
      };
    }
    case "Edit": {
      const oldS = String(i.old_string ?? "");
      const newS = String(i.new_string ?? "");
      return {
        title: `Edit ${rel}`,
        what: i.replace_all ? "Replace every match in the file" : "Replace one block",
        files: rel ? [rel] : [],
        preview: lineDiff(oldS, newS, rel ?? "file"),
      };
    }
    case "MultiEdit": {
      const edits = Array.isArray(i.edits) ? (i.edits as Array<Record<string, unknown>>) : [];
      return {
        title: `Edit ${rel} (${edits.length} changes)`,
        what: `${edits.length} replacements in one file`,
        files: rel ? [rel] : [],
        preview: edits.map((e) => lineDiff(String(e.old_string ?? ""), String(e.new_string ?? ""), rel ?? "file")).join("\n"),
      };
    }
    case "NotebookEdit":
      return { title: `Edit notebook ${rel}`, what: `Change a notebook cell`, files: rel ? [rel] : [], preview: String(i.new_source ?? "") };
    case "Bash":
    case "Shell": {
      const cmd = String(i.command ?? "");
      const desc = typeof i.description === "string" ? i.description : "Run a command";
      return { title: `Run: ${truncate(cmd, 60)}`, what: desc, files: [], preview: `$ ${cmd}` };
    }
    case "ApplyChange": {
      const kind = String(i.change ?? "modified");
      const verb = kind === "added" ? "Add" : kind === "deleted" ? "Delete" : kind === "renamed" ? "Rename to" : "Change";
      return { title: `${verb} ${rel}`, what: `The agent's change to ${rel}`, files: rel ? [rel] : [], preview: String(i.diff ?? "") };
    }
    case "Setup": {
      const cmds = Array.isArray(i.commands) ? (i.commands as unknown[]).map((c) => (Array.isArray(c) ? c.map(String) : [])) : [];
      const where = typeof i.cwd === "string" ? `\n  in ${i.cwd}` : "";
      return { title: String(i.title ?? "Set up your toolchain"), what: String(i.what ?? "Install or configure a tool"), files: [], preview: cmds.map((c) => `$ ${c.map(shellQuote).join(" ")}`).join("\n") + where };
    }
    case "WebFetch":
      return { title: `Fetch ${String(i.url ?? "")}`, what: "Read a web page", files: [] };
    case "WebSearch":
      return { title: `Search the web`, what: String(i.query ?? ""), files: [] };
    default:
      return {
        title: call.tool,
        what: `Call ${call.tool}`,
        files: rel ? [rel] : [],
        preview: truncate(JSON.stringify(i, null, 2), 2000),
      };
  }
}

const shellQuote = (a: string) => (/^[\w@%+=:,./\\-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`);

function relOrRaw(root: string, p: string): string {
  try {
    return resolveInside(root, p)?.rel ?? p;
  } catch {
    return p;
  }
}

function readIfSmall(root: string, p: string): string | null {
  try {
    const r = resolveInside(root, p);
    if (!r || !existsSync(r.abs)) return null;
    if (statSync(r.abs).size > MAX_PREVIEW_BYTES) return "";
    return readFileSync(r.abs, "utf8");
  } catch {
    return null;
  }
}

/** The text a write proposes, unless it carries a secret (editing a redacted copy would write the placeholder). */
function editableText(call: ToolCall, vault?: SecretVault): string | undefined {
  const i = call.input;
  const text = call.tool === "Write" || call.tool === "ApplyChange" ? i.content : call.tool === "Edit" && !i.replace_all ? i.new_string : undefined;
  if (typeof text !== "string") return undefined;
  return redact(text, vault) === text ? text : undefined;
}

const countLines = (s: string) => (s === "" ? 0 : s.split("\n").length);
const truncate = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
