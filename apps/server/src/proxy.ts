import { PRICES, type Config } from "./config.ts";
import type { Db } from "./db.ts";
import type { Fetch } from "./billing.ts";
import { balance, debit } from "./store.ts";

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Server-side web searches, billed per search. */
  webSearches?: number;
}

/** $10 per 1,000 web searches. */
const WEB_SEARCH_MICRO = 10_000;

/** Cost in millionths of a dollar (prices are dollars per million tokens). */
export function costMicro(model: string, u: Usage): number {
  const p = PRICES[model];
  if (!p) return 0;
  return Math.ceil(u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite + (u.webSearches ?? 0) * WEB_SEARCH_MICRO);
}

const anthropicError = (status: number, type: string, message: string) =>
  new Response(JSON.stringify({ type: "error", error: { type, message } }), { status, headers: { "content-type": "application/json" } });

const MAX_BODY = 32 * 1024 * 1024;

/**
 * Pro's managed credits: an Anthropic-compatible /v1/messages endpoint. The
 * app (agent and coach) points its base URL here and sends its Workbench
 * session as the API key. Requests pass straight through with the server's
 * key; only the usage numbers are read, to debit credits. Bodies are never
 * stored or logged.
 */
export async function proxyMessages(
  req: Request,
  ctx: { db: Db; cfg: Config; fetch: Fetch; userId: string; pro: boolean; path: "/v1/messages" | "/v1/messages/count_tokens" },
): Promise<Response> {
  const a = ctx.cfg.anthropic;
  if (!a) return anthropicError(503, "api_error", "Managed credits are not available on this server.");
  if (!ctx.pro) return anthropicError(403, "permission_error", "Managed credits come with Workbench Pro. Add your own Anthropic key in Settings, or upgrade.");
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_BODY) return anthropicError(413, "request_too_large", "Request too large.");
  const raw = await req.text();
  if (raw.length > MAX_BODY) return anthropicError(413, "request_too_large", "Request too large.");
  let model = "";
  try {
    const body = JSON.parse(raw) as { model?: unknown; speed?: unknown; service_tier?: unknown };
    model = String(body.model ?? "");
    // Premium-priced options are not part of the credits; refuse rather than bill them at the standard rate.
    if (body.speed !== undefined && body.speed !== "standard") return anthropicError(400, "invalid_request_error", "Fast mode is not included in Workbench credits.");
    if (body.service_tier !== undefined && body.service_tier !== "auto" && body.service_tier !== "standard_only") return anthropicError(400, "invalid_request_error", "That service tier is not included in Workbench credits.");
  } catch {
    return anthropicError(400, "invalid_request_error", "Body is not JSON.");
  }
  if (!PRICES[model]) return anthropicError(400, "invalid_request_error", `Managed credits cover ${Object.keys(PRICES).join(", ")}. ${model || "This model"} is not one of them.`);
  const isCount = ctx.path === "/v1/messages/count_tokens";
  if (!isCount && (await balance(ctx.db, ctx.userId)) <= 0) {
    return anthropicError(402, "billing_error", "This month's Workbench credits are used up. They renew with your next payment, or add your own Anthropic key in Settings.");
  }

  const headers: Record<string, string> = { "content-type": "application/json", "x-api-key": a.key, "anthropic-version": req.headers.get("anthropic-version") ?? "2023-06-01" };
  const beta = req.headers.get("anthropic-beta");
  if (beta) headers["anthropic-beta"] = beta;
  const upstream = await ctx.fetch(`${a.url}${ctx.path}`, { method: "POST", headers, body: raw, signal: req.signal });
  const outHeaders = new Headers();
  for (const h of ["content-type", "request-id", "retry-after", "anthropic-ratelimit-requests-remaining"]) {
    const v = upstream.headers.get(h);
    if (v) outHeaders.set(h, v);
  }
  if (isCount || !upstream.ok || !upstream.body) return new Response(upstream.body, { status: upstream.status, headers: outHeaders });

  const settle = (u: Usage) => debit(ctx.db, ctx.userId, costMicro(model, u), { model, input: u.input + u.cacheRead + u.cacheWrite, output: u.output }).catch(() => {});
  if ((upstream.headers.get("content-type") ?? "").includes("text/event-stream")) {
    return new Response(upstream.body.pipeThrough(usageTap(settle)), { status: upstream.status, headers: outHeaders });
  }
  const text = await upstream.text();
  try {
    await settle(readUsage((JSON.parse(text) as { usage?: RawUsage }).usage));
  } catch {
    /* unreadable usage: nothing debited */
  }
  return new Response(text, { status: upstream.status, headers: outHeaders });
}

interface RawUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  server_tool_use?: { web_search_requests?: number };
}

function readUsage(u: RawUsage | undefined, prev: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }): Usage {
  if (!u) return prev;
  return {
    input: Math.max(prev.input, u.input_tokens ?? 0),
    output: Math.max(prev.output, u.output_tokens ?? 0),
    cacheRead: Math.max(prev.cacheRead, u.cache_read_input_tokens ?? 0),
    cacheWrite: Math.max(prev.cacheWrite, u.cache_creation_input_tokens ?? 0),
    webSearches: Math.max(prev.webSearches ?? 0, u.server_tool_use?.web_search_requests ?? 0),
  };
}

/** Passes the event stream through untouched while reading usage from message_start and message_delta. */
export function usageTap(onDone: (u: Usage) => void | Promise<void>): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  let buf = "";
  let usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const scan = (chunk: string) => {
    buf += chunk;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      try {
        const evt = JSON.parse(line.slice(5)) as { type?: string; message?: { usage?: RawUsage }; usage?: RawUsage };
        if (evt.type === "message_start") usage = readUsage(evt.message?.usage, usage);
        else if (evt.type === "message_delta") usage = readUsage(evt.usage, usage);
      } catch {
        /* not JSON: pass through */
      }
    }
  };
  // `cancel` is in the Streams spec and Node; the bundled DOM types lag behind.
  const transformer: import("node:stream/web").Transformer<Uint8Array, Uint8Array> & { cancel?: () => Promise<void> } = {
    transform(chunk, ctrl) {
      ctrl.enqueue(chunk);
      scan(decoder.decode(chunk, { stream: true }));
    },
    async flush() {
      scan(decoder.decode() + "\n");
      await onDone(usage);
    },
    // The app stopped reading (a stopped session): bill what was used so far.
    async cancel() {
      await onDone(usage);
    },
  };
  return new TransformStream(transformer);
}
