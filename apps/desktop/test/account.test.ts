import { createHmac } from "node:crypto";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { generateLicenceKeys, signLicence, type KeyStore } from "@workbench/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../server/src/app.ts";
import type { Config } from "../../server/src/config.ts";
import { migrate, pgliteDb, type Db } from "../../server/src/db.ts";
import { Account, CONSENT_VERSION } from "../src/main/account.ts";
import type { AccountStatus } from "../src/shared/api.ts";

/** The real server (in-process Postgres), with GitHub, Razorpay and Anthropic faked. */
const keys = generateLicenceKeys();
const SERVER = "https://api.workbench.test";
const cfg: Config = {
  publicUrl: SERVER,
  licencePrivateKey: keys.privateKey,
  githubClientId: "gh",
  consentVersion: CONSENT_VERSION,
  anthropic: { key: "sk-ant-server", url: "https://anthropic.test" },
  proMonthlyCreditMicro: 5_000_000,
  razorpay: { keyId: "k", keySecret: "s", webhookSecret: "wh", planId: "plan" },
};
let db: Db;
let server: ReturnType<typeof createApp>;
let ghApproved = false;
const outside = async (url: string) => {
  const j = (b: unknown) => new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } });
  if (url.includes("/login/device/code")) return j({ device_code: "dc", user_code: "WDJB-MJHT", verification_uri: "https://github.com/login/device", interval: 5, expires_in: 900 });
  if (url.includes("/login/oauth/access_token")) return j(ghApproved ? { access_token: "gho_x" } : { error: "authorization_pending" });
  if (url.endsWith("/user")) return j({ id: 77, login: "dev-desk" });
  if (url.endsWith("/user/emails")) return j([]);
  if (url.endsWith("/v1/subscriptions")) return j({ id: "sub_d", short_url: "https://rzp.io/i/d", status: "created" });
  if (url.includes("/v1/subscriptions/")) return j({});
  return j({ error: "unexpected" });
};
/** The app's fetch, routed into the in-process server. */
const appFetch = async (url: string, init?: RequestInit) => server.request(url.replace(SERVER, ""), init);

beforeAll(async () => {
  db = await pgliteDb();
  await migrate(db);
  server = createApp({ db, cfg, fetch: outside as typeof fetch });
}, 60_000);
afterAll(() => db.close());

function memoryKeys(): KeyStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { backend: "file", map, get: async (k) => map.get(k) ?? null, set: async (k, v) => void map.set(k, v), delete: async (k) => void map.delete(k) };
}

function account(store = memoryKeys(), dir = mkdtempSync(path.join(tmpdir(), "wb-acct-"))) {
  const seen: AccountStatus[] = [];
  let ticks = 0;
  const a = new Account({
    serverUrl: SERVER,
    publicKey: keys.publicKey,
    keys: store,
    dataDir: dir,
    emit: (s) => seen.push(s),
    fetch: appFetch,
    sleep: async () => {
      if (++ticks === 2) ghApproved = true; // the developer approves on GitHub while the app polls
    },
  });
  return { a, seen, store, dir };
}

const until = async (f: () => boolean) => {
  for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(f()).toBe(true);
};

describe("account (app against the real server)", () => {
  it("is honest when the build has no server", async () => {
    const a = new Account({ serverUrl: "", publicKey: "", keys: memoryKeys(), dataDir: tmpdir(), emit: () => {} });
    expect((await a.status()).state).toBe("unavailable");
    expect(await a.managed()).toBeNull();
  });

  it("signs in with a code, keeps the session in the keychain and the licence on disk, and gets Pro credits after payment", async () => {
    ghApproved = false;
    const { a, seen, store, dir } = account();
    expect(await a.status()).toEqual({ state: "signed-out", consentVersion: CONSENT_VERSION });
    expect(await a.signIn()).toEqual({ state: "signing-in", userCode: "WDJB-MJHT", verificationUri: "https://github.com/login/device" });
    await until(() => seen.at(-1)?.state === "signed-in");
    expect(seen.at(-1)).toMatchObject({ state: "signed-in", login: "dev-desk", plan: "free", offline: false });
    expect(store.map.get("workbench-session")).toMatch(/^wbs_/);
    expect(existsSync(path.join(dir, "licence.txt"))).toBe(true);
    expect(await a.managed()).toBeNull(); // free: no credits

    expect(await a.checkout("INR")).toBe("https://rzp.io/i/d");
    const userId = (await db.query<{ id: string }>("select id from users where github_id = 77"))[0]!.id;
    const raw = JSON.stringify({ event: "subscription.charged", payload: { subscription: { entity: { id: "sub_d", status: "active", current_end: Math.floor(Date.now() / 1000) + 86400 * 30, notes: { user_id: userId } } } } });
    await server.request("/webhooks/razorpay", { method: "POST", body: raw, headers: { "x-razorpay-signature": createHmac("sha256", "wh").update(raw).digest("hex"), "x-razorpay-event-id": "e1" } });
    expect(await a.status()).toMatchObject({ plan: "pro", creditsUsd: 5, renews: true });
    expect(await a.managed()).toEqual({ apiKey: store.map.get("workbench-session"), baseUrl: SERVER });

    // Offline, the signed licence still says Pro.
    const offline = new Account({ serverUrl: SERVER, publicKey: keys.publicKey, keys: store, dataDir: dir, emit: () => {}, fetch: async () => Promise.reject(new Error("offline")) });
    expect(await offline.status()).toMatchObject({ state: "signed-in", plan: "pro", offline: true, login: "dev-desk" });
    expect(await offline.managed()).not.toBeNull();

    const exported = JSON.parse(await a.exportData());
    expect(exported.account.login).toBe("dev-desk");
    await a.deleteAccount();
    expect(store.map.has("workbench-session")).toBe(false);
    expect(existsSync(path.join(dir, "licence.txt"))).toBe(false);
    expect((await a.status()).state).toBe("signed-out");
  });

  it("does not trust a licence file it did not get from the server", async () => {
    const { a, store, dir } = account();
    store.map.set("workbench-session", "wbs_" + "x".repeat(43));
    const forged = signLicence({ sub: "u", login: "me", plan: "pro", iat: 0, exp: 9e9 }, generateLicenceKeys().privateKey);
    writeFileSync(path.join(dir, "licence.txt"), forged);
    expect(a.licence()).toBeNull();
    expect(await a.managed()).toBeNull();
    // The server does not know that session either: signed out, and the stale files go.
    expect((await a.status()).state).toBe("signed-out");
    expect(store.map.has("workbench-session")).toBe(false);
  });
});
