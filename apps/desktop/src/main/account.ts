import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { KeyStore } from "@workbench/core";
import { verifyLicence, type Licence } from "@workbench/core/licence";
import type { AccountStatus } from "../shared/api.ts";

/** The privacy notice and terms this build shows; the server refuses sign-in for any other version. */
export const CONSENT_VERSION = "2026-12-16";
const SESSION_KEY = "workbench-session";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface AccountDeps {
  /** Workbench's server; empty in builds without one (accounts then say so). */
  serverUrl: string;
  /** The licence public key built into this release. */
  publicKey: string;
  keys: KeyStore;
  dataDir: string;
  emit: (s: AccountStatus) => void;
  fetch?: Fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  device?: string;
}

/**
 * The account side of the app: GitHub sign-in through Workbench's server, the
 * signed licence (checked offline, so Pro keeps working on a train), Pro
 * checkout, and the developer's data rights. Accounts are optional: every
 * module works signed out with your own key.
 */
export class Account {
  private signing: { id: string; abort: AbortController } | null = null;
  private last: AccountStatus | null = null;

  constructor(private d: AccountDeps) {}

  private get fetch(): Fetch {
    return this.d.fetch ?? globalThis.fetch;
  }
  private get licenceFile() {
    return path.join(this.d.dataDir, "licence.txt");
  }
  private now() {
    return this.d.now?.() ?? Date.now();
  }

  available(): boolean {
    return !!this.d.serverUrl && !!this.d.publicKey;
  }

  async token(): Promise<string | null> {
    return this.available() ? this.d.keys.get(SESSION_KEY) : null;
  }

  /** The cached licence, if its signature holds and it has not expired. */
  licence(): Licence | null {
    if (!this.available() || !existsSync(this.licenceFile)) return null;
    const r = verifyLicence(readFileSync(this.licenceFile, "utf8").trim(), this.d.publicKey, this.now());
    return r.ok ? r.licence : null;
  }

  /** For the built-in agent and the coach on Pro without their own key. */
  async managed(): Promise<{ apiKey: string; baseUrl: string } | null> {
    const token = await this.token();
    return token && this.licence()?.plan === "pro" ? { apiKey: token, baseUrl: this.d.serverUrl } : null;
  }

  async status(): Promise<AccountStatus> {
    if (!this.available()) return this.set({ state: "unavailable", message: "This build has no Workbench account server. Everything works with your own Anthropic key." });
    if (this.signing && this.last?.state === "signing-in") return this.last;
    const token = await this.token();
    if (!token) return this.set({ state: "signed-out", consentVersion: CONSENT_VERSION });
    try {
      const res = await this.call("GET", "/me", token);
      if (res.status === 401) {
        await this.forget();
        return this.set({ state: "signed-out", consentVersion: CONSENT_VERSION, message: "You were signed out. Sign in again." });
      }
      if (!res.ok) throw new Error(String(res.status));
      return this.set(this.fromMe(await res.json()));
    } catch {
      const lic = this.licence();
      return this.set({
        state: "signed-in",
        login: lic?.login ?? "you",
        plan: lic?.plan ?? "free",
        periodEnd: lic?.periodEnd ? new Date(lic.periodEnd * 1000).toISOString() : null,
        renews: false,
        creditsUsd: null,
        payments: { razorpay: false, stripe: false },
        offline: true,
      });
    }
  }

  /** Start GitHub sign-in. Returns the code to show; polling continues in the background. */
  async signIn(): Promise<AccountStatus> {
    if (!this.available()) return this.status();
    this.signing?.abort.abort();
    const res = await this.call("POST", "/auth/device/start", null, { consentVersion: CONSENT_VERSION, device: this.d.device ?? "" });
    const body = (await res.json().catch(() => ({}))) as { id?: string; userCode?: string; verificationUri?: string; interval?: number; expiresIn?: number; error?: string };
    if (res.status === 409) throw new Error("Workbench's privacy notice or terms changed since this version. Update Workbench to sign in.");
    if (!res.ok || !body.id || !body.userCode) throw new Error(body.error ?? "Could not start sign-in. Check your connection and try again.");
    const abort = new AbortController();
    this.signing = { id: body.id, abort };
    void this.poll(body.id, (body.interval ?? 5) * 1000, this.now() + (body.expiresIn ?? 900) * 1000, abort.signal);
    return this.set({ state: "signing-in", userCode: body.userCode, verificationUri: body.verificationUri ?? "https://github.com/login/device" });
  }

  cancelSignIn(): Promise<AccountStatus> {
    this.signing?.abort.abort();
    this.signing = null;
    this.last = null;
    return this.status();
  }

  private async poll(id: string, intervalMs: number, until: number, signal: AbortSignal): Promise<void> {
    const sleep = this.d.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    let wait = intervalMs;
    while (!signal.aborted && this.now() < until) {
      await sleep(wait);
      if (signal.aborted) return;
      let r: { state?: string; token?: string } = {};
      try {
        const res = await this.call("POST", "/auth/device/poll", null, { id });
        r = (await res.json()) as typeof r;
      } catch {
        continue; // offline for a moment: keep trying until the code expires
      }
      if (r.state === "pending") continue;
      if (r.state === "slow_down") {
        wait += 5000;
        continue;
      }
      this.signing = null;
      if (r.state === "done" && r.token) {
        await this.d.keys.set(SESSION_KEY, r.token);
        this.saveLicence((r as { licence?: string }).licence);
        this.last = null;
        this.set(this.fromMe(r));
      } else {
        this.last = null;
        this.set({ state: "signed-out", consentVersion: CONSENT_VERSION, message: r.state === "denied" ? "Sign-in was cancelled on GitHub." : "The sign-in code expired. Try again." });
      }
      return;
    }
  }

  async signOut(): Promise<AccountStatus> {
    const token = await this.token();
    if (token) await this.call("POST", "/auth/logout", token).catch(() => undefined);
    await this.forget();
    return this.status();
  }

  /** A hosted payment page: Razorpay for INR (UPI Autopay or card), Stripe for USD. */
  async checkout(currency: "INR" | "USD"): Promise<string> {
    const body = await this.authed<{ url?: string }>("POST", "/billing/checkout", { currency });
    if (!body.url || !/^https:\/\//.test(body.url)) throw new Error("The payment page did not open. Try again.");
    return body.url;
  }

  async cancelPro(): Promise<AccountStatus> {
    const body = await this.authed<Record<string, unknown>>("POST", "/billing/cancel");
    this.saveLicence(body.licence as string | undefined);
    return this.set(this.fromMe(body));
  }

  /** Everything the server holds about you, as JSON. */
  async exportData(): Promise<string> {
    return JSON.stringify(await this.authed("GET", "/me/export"), null, 2);
  }

  /** Erase the account on the server (cancelling any payment) and sign out here. */
  async deleteAccount(): Promise<AccountStatus> {
    await this.authed("DELETE", "/me");
    await this.forget();
    return this.status();
  }

  // ---------- helpers ----------

  private async authed<T>(method: string, p: string, body?: unknown): Promise<T> {
    const token = await this.token();
    if (!token) throw new Error("Sign in first.");
    const res = await this.call(method, p, token, body);
    const json = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (res.status === 401) {
      await this.forget();
      throw new Error("You were signed out. Sign in again.");
    }
    if (!res.ok) throw new Error(json.error ?? "Workbench's server did not answer. Try again in a minute.");
    return json;
  }

  private call(method: string, p: string, token: string | null, body?: unknown): Promise<Response> {
    return this.fetch(`${this.d.serverUrl}${p}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15_000),
    });
  }

  private fromMe(me: Record<string, any>): AccountStatus {
    this.saveLicence(me.licence);
    return {
      state: "signed-in",
      login: String(me.user?.login ?? ""),
      plan: me.plan === "pro" ? "pro" : "free",
      periodEnd: me.periodEnd ? new Date(Number(me.periodEnd) * 1000).toISOString() : null,
      renews: !!me.renews,
      creditsUsd: me.plan === "pro" ? Math.max(0, Number(me.creditsMicro ?? 0)) / 1_000_000 : null,
      payments: { razorpay: !!me.payments?.razorpay, stripe: !!me.payments?.stripe },
      offline: false,
    };
  }

  private saveLicence(licence: string | undefined): void {
    if (!licence || !verifyLicence(licence, this.d.publicKey, this.now()).ok) return;
    mkdirSync(this.d.dataDir, { recursive: true });
    writeFileSync(this.licenceFile, licence);
  }

  private async forget(): Promise<void> {
    await this.d.keys.delete(SESSION_KEY);
    rmSync(this.licenceFile, { force: true });
  }

  private set(s: AccountStatus): AccountStatus {
    this.last = s;
    this.d.emit(s);
    return s;
  }
}
