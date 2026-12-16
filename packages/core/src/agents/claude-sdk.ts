import { changes, checkpoint } from "../git.ts";
import { startRedactingProxy } from "../redact-proxy.ts";
import { redact } from "../secrets.ts";
import { EventQueue } from "./queue.ts";
import type { AgentAdapter, AgentEvent, AgentRunContext, Detection } from "./types.ts";

/**
 * Claude through the Agent SDK, in process. The strongest control: every
 * tool call passes the Workbench gate before it runs.
 *
 * Defence in depth:
 * - a PreToolUse hook gates every call (hooks fire even for tools the SDK
 *   would otherwise auto-allow);
 * - canUseTool gates anything that still asks for permission (same answer,
 *   cached by tool-use id, so the developer sees one card);
 * - settingSources is empty, so no allow-rules from the developer's own
 *   Claude settings can bypass the gate;
 * - the agent's environment is an allowlist, so shell commands cannot read
 *   the developer's other secrets.
 */

/** The SDK's query function, injectable so tests can run without a network. */
export type QueryFn = (params: { prompt: string; options: Record<string, unknown> }) => AsyncIterable<Record<string, unknown>>;

const ENV_ALLOW = ["PATH", "HOME", "USER", "LANG", "LC_ALL", "TERM", "SHELL", "TMPDIR", "TEMP", "TMP", "SystemRoot", "APPDATA", "LOCALAPPDATA", "USERPROFILE", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"];

export function agentEnv(apiKey: string | undefined, base: NodeJS.ProcessEnv = process.env, baseUrl?: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of ENV_ALLOW) {
    const v = base[k];
    if (v !== undefined) env[k] = v;
  }
  if (apiKey) env.ANTHROPIC_API_KEY = apiKey;
  if (baseUrl) {
    // Workbench Pro: model calls go to Workbench's metered endpoint, which takes only current models.
    env.ANTHROPIC_BASE_URL = baseUrl;
    env.ANTHROPIC_DEFAULT_HAIKU_MODEL = "claude-haiku-5-5";
    env.ANTHROPIC_SMALL_FAST_MODEL = "claude-haiku-5-5";
  }
  return env;
}

export const WORKBENCH_SYSTEM_PROMPT = `You are working inside Workbench, where a developer reviews each of your steps.
- Work in small steps. Before each change, say in one or two plain sentences what you will do and why.
- Every file write and most commands are shown to the developer as a step card; they may accept or reject it. If rejected, read their note and adjust; do not retry the same thing.
- Never read or print secrets (.env files, keys, tokens). Workbench injects secrets at run time.
- Do not run git commands that change history; Workbench makes a checkpoint after each accepted step.`;

export interface ClaudeSdkOptions {
  apiKey?: string;
  /** Send model calls here instead of api.anthropic.com (Workbench Pro credits; apiKey is then the Workbench session). */
  baseUrl?: string;
  /** Override for tests. */
  queryFn?: QueryFn;
  /** Where the local redacting hop sends requests (tests). */
  proxyFetch?: typeof fetch;
}

export class ClaudeSdkAdapter implements AgentAdapter {
  readonly id = "claude-sdk";
  readonly name = "Claude (Agent SDK, built in)";
  readonly control = "tool" as const;

  constructor(private opts: ClaudeSdkOptions = {}) {}

  async detect(): Promise<Detection> {
    if (this.opts.queryFn) return { available: true, detail: "test query function" };
    const key = this.opts.apiKey ?? process.env.ANTHROPIC_API_KEY;
    if (key && this.opts.baseUrl) return { available: true, detail: "Workbench Pro credits" };
    return key ? { available: true } : { available: false, detail: "needs an Anthropic API key (wb key set)" };
  }

  run(task: string, ctx: AgentRunContext): AsyncIterable<AgentEvent> {
    const q = new EventQueue<AgentEvent>();
    void this.drive(task, ctx, q).finally(() => q.close());
    return q;
  }

  private async drive(task: string, ctx: AgentRunContext, q: EventQueue<AgentEvent>): Promise<void> {
    const dirty = await changes(ctx.root);
    if (dirty.length > 0) {
      q.push({ type: "done", ok: false, summary: `The project has ${dirty.length} uncommitted change(s). Commit or stash them first, so Workbench can checkpoint only the agent's work.` });
      return;
    }
    const queryFn = this.opts.queryFn ?? (await loadQuery());
    const gate = ctx.gate;

    const preToolUse = async (input: Record<string, unknown>, toolUseId: string | undefined, o: { signal: AbortSignal }) => {
      const tool = String(input.tool_name ?? "");
      const toolInput = (input.tool_input ?? {}) as Record<string, unknown>;
      const r = await gate.check({ tool, input: toolInput }, toolUseId ?? (input.tool_use_id as string | undefined), o.signal);
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: r.allowed ? "allow" : "deny",
          permissionDecisionReason: r.allowed ? r.card.reason : r.message,
          ...(r.updatedInput ? { updatedInput: r.updatedInput } : {}),
        },
      };
    };

    const canUseTool = async (tool: string, input: Record<string, unknown>, o: { signal: AbortSignal; toolUseID?: string }) => {
      const r = await gate.check({ tool, input }, o.toolUseID, o.signal);
      return r.allowed
        ? { behavior: "allow" as const, updatedInput: r.updatedInput ?? input }
        : { behavior: "deny" as const, message: r.message ?? "Blocked by Workbench." };
    };

    const abort = new AbortController();
    ctx.signal?.addEventListener("abort", () => abort.abort(), { once: true });

    // Every model request (tool results carry file contents and command output) goes through
    // SecretVault redaction on this computer before it leaves, via a local hop.
    const env = agentEnv(this.opts.apiKey ?? process.env.ANTHROPIC_API_KEY, process.env, this.opts.baseUrl);
    const proxy = await startRedactingProxy({ upstream: this.opts.baseUrl ?? "https://api.anthropic.com", vault: ctx.vault, ...(this.opts.proxyFetch ? { fetch: this.opts.proxyFetch } : {}) });
    env.ANTHROPIC_BASE_URL = proxy.url;

    const options: Record<string, unknown> = {
      cwd: ctx.root,
      permissionMode: "default",
      settingSources: [],
      canUseTool,
      hooks: { PreToolUse: [{ hooks: [preToolUse] }] },
      systemPrompt: { type: "preset", preset: "claude_code", append: ctx.instructions ? `${WORKBENCH_SYSTEM_PROMPT}\n\n${ctx.instructions}` : WORKBENCH_SYSTEM_PROMPT },
      env,
      abortController: abort,
      ...(ctx.model ? { model: ctx.model } : {}),
      ...(ctx.budgetUsd ? { maxBudgetUsd: ctx.budgetUsd } : {}),
    };

    let cost = 0;
    let ok = false;
    let summary = "";
    try {
      // The task text is the developer's own words, but it can still contain a pasted key.
      for await (const msg of queryFn({ prompt: redact(task, ctx.vault), options })) {
        if (msg.type === "assistant") {
          const content = ((msg.message as { content?: unknown[] } | undefined)?.content ?? []) as Array<Record<string, unknown>>;
          for (const block of content) {
            if (block.type === "text" && typeof block.text === "string") q.push({ type: "text", text: block.text });
          }
        } else if (msg.type === "result") {
          cost = Number(msg.total_cost_usd ?? 0);
          ok = msg.subtype === "success" && !msg.is_error;
          summary = typeof msg.result === "string" ? msg.result : String(msg.subtype ?? "");
          q.push({ type: "cost", usd: cost });
        }
      }
    } catch (e) {
      summary = e instanceof Error ? e.message : String(e);
      ok = false;
    } finally {
      await proxy.close();
    }
    if (proxy.redactions() > 0) q.push({ type: "text", text: `Workbench removed secrets from ${proxy.redactions()} part(s) of the model requests before they left this computer.` });

    // Everything the developer accepted in this session becomes one checkpoint.
    const changed = await changes(ctx.root).catch(() => []);
    if (changed.length > 0) {
      const sha = await checkpoint(ctx.root, {
        stepId: `claude-${Date.now().toString(36)}`,
        title: `Workbench: ${firstLine(redact(task, ctx.vault))}`,
        body: `Agent: Claude (Agent SDK)\nCost: $${cost.toFixed(4)}`,
      });
      if (sha) q.push({ type: "checkpoint", sha, files: changed.map((c) => c.path) });
    }
    q.push({ type: "done", ok, summary, costUsd: cost });
  }
}

async function loadQuery(): Promise<QueryFn> {
  const sdk = await import("@anthropic-ai/claude-agent-sdk");
  return sdk.query as unknown as QueryFn;
}

const firstLine = (s: string) => {
  const l = s.trim().split("\n")[0] ?? "";
  return l.length > 60 ? l.slice(0, 59) + "…" : l;
};
