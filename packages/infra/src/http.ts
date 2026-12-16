import { redact } from "@workbench/core";
import { ProviderError, type Fetch, type ProviderId } from "./types.ts";

export interface Client {
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body: unknown): Promise<T>;
  put<T>(path: string, body: unknown): Promise<T>;
  del(path: string): Promise<void>;
}

/** A JSON client for one provider. Errors are plain sentences, with any secret stripped. */
export function client(provider: ProviderId, base: string, token: string, fetchImpl: Fetch = globalThis.fetch as unknown as Fetch, timeoutMs = 30_000): Client {
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    let res: Awaited<ReturnType<Fetch>>;
    try {
      res = await fetchImpl(base + path, {
        method,
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }), "User-Agent": "workbench" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctl.signal,
      });
    } catch (e) {
      throw new ProviderError(`Could not reach ${provider}: ${(e as Error).name === "AbortError" ? "timed out" : (e as Error).message}`, provider);
    } finally {
      clearTimeout(t);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      let detail = "";
      try {
        const j = JSON.parse(text) as { message?: string; error?: { message?: string } | string };
        detail = j.message ?? (typeof j.error === "string" ? j.error : j.error?.message) ?? "";
      } catch {
        detail = text.slice(0, 200);
      }
      const hint = res.status === 401 ? "the token was rejected; make a new one" : res.status === 403 ? "the token lacks permission for this" : res.status === 429 ? "rate limited; try again in a minute" : res.status === 402 ? "the account needs a payment method for this" : "";
      throw new ProviderError(redact(`${provider} said ${res.status}${hint ? ` (${hint})` : ""}${detail ? `: ${detail}` : ""}`.replaceAll(token, "[token]")), provider, res.status);
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  };
  return {
    get: (p) => call("GET", p),
    post: (p, b) => call("POST", p, b),
    put: (p, b) => call("PUT", p, b),
    del: (p) => call("DELETE", p),
  };
}
