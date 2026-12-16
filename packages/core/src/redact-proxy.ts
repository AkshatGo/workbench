import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { redact, SecretVault } from "./secrets.ts";

type Block = Record<string, unknown>;

/**
 * Strip secrets from a Messages API request body: the system prompt, and
 * everything on the user side (the developer's text and every tool result,
 * which is where file contents and command output arrive). Assistant turns
 * are left alone: they are the model's own words, and thinking blocks carry
 * signatures that must not change.
 */
export function redactMessagesRequest(body: Record<string, unknown>, base?: SecretVault): { body: Record<string, unknown>; redactions: number } {
  // First learn from the whole request (a password in a connection URL read from a file
  // is then caught where the developer typed it bare in the task), then redact.
  const vault = base ? base.clone() : new SecretVault();
  vault.learnFrom(JSON.stringify(body));
  let redactions = 0;
  const clean = (s: string) => {
    const r = redact(s, vault);
    if (r !== s) redactions++;
    return r;
  };
  const blocks = (content: unknown): unknown => {
    if (typeof content === "string") return clean(content);
    if (!Array.isArray(content)) return content;
    return content.map((b: Block) => {
      if (!b || typeof b !== "object") return b;
      if (b.type === "text" && typeof b.text === "string") return { ...b, text: clean(b.text) };
      if (b.type === "tool_result") return { ...b, content: blocks(b.content) };
      return b;
    });
  };
  const out: Record<string, unknown> = { ...body };
  if (out.system !== undefined) out.system = blocks(out.system);
  if (Array.isArray(out.messages)) {
    out.messages = (out.messages as Block[]).map((m) => (m && m.role === "user" ? { ...m, content: blocks(m.content) } : m));
  }
  return { body: out, redactions };
}

const PASS_HEADERS = ["x-api-key", "authorization", "anthropic-version", "anthropic-beta", "content-type", "accept", "user-agent", "x-app", "anthropic-dangerous-direct-browser-access"];

export interface RedactingProxy {
  /** Use as ANTHROPIC_BASE_URL. Listens on 127.0.0.1 only. */
  url: string;
  /** How many request fields had something removed, for the session log (never the values). */
  redactions(): number;
  close(): Promise<void>;
}

/**
 * A local hop between the built-in agent and the model API. Every model
 * request the agent makes, including file contents it read and command
 * output, passes through SecretVault redaction before it leaves the
 * computer. The proxy holds no key: it forwards the caller's own headers.
 */
export async function startRedactingProxy(opts: { upstream: string; vault?: SecretVault; fetch?: typeof fetch }): Promise<RedactingProxy> {
  const upstream = opts.upstream.replace(/\/$/, "");
  const doFetch = opts.fetch ?? fetch;
  let count = 0;
  const server = createServer((req, res) => void handle(req, res));

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      let body: string | undefined = chunks.length ? Buffer.concat(chunks).toString("utf8") : undefined;
      const path = req.url ?? "/";
      if (body && req.method === "POST" && /^\/v1\/messages(\/count_tokens)?(\?|$)/.test(path)) {
        const parsed = JSON.parse(body) as Record<string, unknown>;
        const r = redactMessagesRequest(parsed, opts.vault);
        count += r.redactions;
        body = JSON.stringify(r.body);
      } else if (body) {
        // Anything else that carries text is redacted as a whole.
        const v = opts.vault ? opts.vault.clone() : new SecretVault();
        v.learnFrom(body);
        const r = redact(body, v);
        if (r !== body) count++;
        body = r;
      }
      const headers: Record<string, string> = {};
      for (const h of PASS_HEADERS) {
        const v = req.headers[h];
        if (typeof v === "string") headers[h] = v;
      }
      const abort = new AbortController();
      res.on("close", () => abort.abort());
      const up = await doFetch(`${upstream}${path}`, { method: req.method ?? "GET", headers, ...(body !== undefined ? { body } : {}), signal: abort.signal });
      const out: Record<string, string> = {};
      up.headers.forEach((v, k) => {
        if (!["content-encoding", "content-length", "transfer-encoding", "connection"].includes(k)) out[k] = v;
      });
      res.writeHead(up.status, out);
      if (up.body) Readable.fromWeb(up.body as import("node:stream/web").ReadableStream).pipe(res);
      else res.end();
    } catch {
      if (!res.headersSent) res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "Workbench's local model proxy could not reach the model API." } }));
    }
  }

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    redactions: () => count,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}
