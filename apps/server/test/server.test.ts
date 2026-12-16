import { createHmac } from "node:crypto";
import { generateLicenceKeys, signLicence, verifyLicence } from "@workbench/licence";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, housekeeping } from "../src/app.ts";
import type { Config } from "../src/config.ts";
import { migrate, pgliteDb, type Db } from "../src/db.ts";
import { costMicro, usageTap } from "../src/proxy.ts";
import { planOf } from "../src/store.ts";

const keys = generateLicenceKeys();
const cfg: Config = {
  publicUrl: "https://api.workbench.test",
  licencePrivateKey: keys.privateKey,
  githubClientId: "gh-client",
  consentVersion: "2026-12-16",
  anthropic: { key: "sk-ant-server-key-xxxxxxxx", url: "https://anthropic.test" },
  proMonthlyCreditMicro: 10_000_000,
  razorpay: { keyId: "rzp_test_k", keySecret: "rzp-secret", webhookSecret: "rzp-whsec", planId: "plan_pro" },
  stripe: { secretKey: "sk_test_stripe", webhookSecret: "whsec_stripe", priceId: "price_pro" },
};

/** A fake of every outside service the server talks to; records each call. */
function fakeWorld() {
  const calls: { url: string; init?: RequestInit }[] = [];
  let ghPolls = 0;
  let nextGithubId = 1000;
  const json = (b: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", ...headers } });
  const world = {
    calls,
    githubUser: { id: nextGithubId, login: "dev-one" },
    anthropicStream: false,
    fetch: async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url === "https://github.com/login/device/code") return json({ device_code: "gh-device-secret", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", interval: 5, expires_in: 900 });
      if (url === "https://github.com/login/oauth/access_token") return json(ghPolls++ === 0 ? { error: "authorization_pending" } : { access_token: "gho_token" });
      if (url === "https://api.github.com/user") return json(world.githubUser);
      if (url === "https://api.github.com/user/emails") return json([{ email: "dev@example.test", primary: true, verified: true }]);
      if (url === "https://api.razorpay.com/v1/subscriptions") return json({ id: "sub_rzp_1", short_url: "https://rzp.io/i/abc", status: "created" });
      if (url.startsWith("https://api.razorpay.com/v1/subscriptions/")) return json({ id: "sub_rzp_1", status: "cancelled" });
      if (url === "https://api.stripe.com/v1/checkout/sessions") return json({ id: "cs_1", url: "https://checkout.stripe.test/cs_1" });
      if (url.startsWith("https://api.stripe.com/v1/subscriptions/")) return json({ id: "sub_st_1", status: "canceled" });
      if (url === "https://anthropic.test/v1/messages") {
        if (world.anthropicStream) {
          const sse = [
            `event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":1000,"output_tokens":1,"cache_read_input_tokens":2000}}}\n\n`,
            `event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}\n\n`,
            `event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":500}}\n\n`,
            `event: message_stop\ndata: {"type":"message_stop"}\n\n`,
          ];
          const body = new ReadableStream({
            start(ctrl) {
              for (const s of sse) ctrl.enqueue(new TextEncoder().encode(s));
              ctrl.close();
            },
          });
          return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
        }
        return json({ id: "msg_1", content: [{ type: "text", text: "hi" }], usage: { input_tokens: 1000, output_tokens: 500 } }, 200, { "request-id": "req_1" });
      }
      if (url === "https://anthropic.test/v1/messages/count_tokens") return json({ input_tokens: 12 });
      return json({ error: "unexpected " + url }, 599);
    },
  };
  return world;
}

let db: Db;
let world: ReturnType<typeof fakeWorld>;
let clock = Date.parse("2026-12-16T12:00:00Z");
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  db = await pgliteDb();
  expect(await migrate(db)).toEqual(["001_init.sql"]);
  expect(await migrate(db)).toEqual([]);
  world = fakeWorld();
  app = createApp({ db, cfg, fetch: world.fetch as typeof fetch, now: () => clock });
}, 60_000);
afterAll(() => db.close());

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
const get = (path: string, token: string) => app.request(path, { headers: { authorization: `Bearer ${token}` } });

async function signIn(githubId = 1000, login = "dev-one"): Promise<{ token: string; userId: string }> {
  world.githubUser = { id: githubId, login };
  const start = await (await post("/auth/device/start", { consentVersion: cfg.consentVersion, device: "laptop" })).json() as any;
  let r: any;
  for (let i = 0; i < 3; i++) {
    r = await (await post("/auth/device/poll", { id: start.id })).json() as any;
    if (r.state === "done") break;
  }
  return { token: r.token, userId: r.user.id };
}

function rzpWebhook(event: string, sub: Record<string, unknown>, eventId: string) {
  const raw = JSON.stringify({ event, created_at: 1, payload: { subscription: { entity: sub } } });
  const sig = createHmac("sha256", cfg.razorpay!.webhookSecret).update(raw).digest("hex");
  return post("/webhooks/razorpay", raw, { "x-razorpay-signature": sig, "x-razorpay-event-id": eventId });
}
function stripeWebhook(evt: Record<string, unknown>, opts: { secret?: string; t?: number } = {}) {
  const raw = JSON.stringify(evt);
  const t = opts.t ?? Math.floor(clock / 1000);
  const sig = createHmac("sha256", opts.secret ?? cfg.stripe!.webhookSecret).update(`${t}.${raw}`).digest("hex");
  return post("/webhooks/stripe", raw, { "stripe-signature": `t=${t},v1=${sig}` });
}

describe("sign-in", () => {
  it("refuses to start before the current privacy notice is accepted", async () => {
    const r = await post("/auth/device/start", { consentVersion: "2025-01-01" });
    expect(r.status).toBe(409);
    expect((await r.json() as any).consentVersion).toBe(cfg.consentVersion);
  });

  it("signs in through GitHub's device flow without giving the app GitHub's codes or token", async () => {
    const start = await (await post("/auth/device/start", { consentVersion: cfg.consentVersion, device: "laptop" })).json() as any;
    expect(start).toMatchObject({ userCode: "ABCD-1234", verificationUri: "https://github.com/login/device" });
    expect(JSON.stringify(start)).not.toContain("gh-device-secret");
    const { token, userId } = await signIn();
    expect(token).toMatch(/^wbs_/);
    const me = await (await get("/me", token)).json() as any;
    expect(me).toMatchObject({ user: { id: userId, login: "dev-one", email: "dev@example.test" }, plan: "free", creditsMicro: 0 });
    const lic = verifyLicence(me.licence, keys.publicKey, clock);
    expect(lic.ok && lic.licence.plan).toBe("free");
    // Only a hash of the session is stored.
    const rows = await db.query<{ token_hash: string }>("select token_hash from sessions");
    expect(rows.every((r) => !r.token_hash.startsWith("wbs_"))).toBe(true);
    expect(JSON.stringify(await db.query("select * from users"))).not.toContain("gho_token");
  });

  it("rejects missing, malformed and signed-out sessions", async () => {
    expect((await get("/me", "nope")).status).toBe(401);
    const { token } = await signIn();
    expect((await app.request("/auth/logout", { method: "POST", headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
    expect((await get("/me", token)).status).toBe(401);
  });

  it("serves health, webhooks and crash intake without a session", async () => {
    expect((await app.request("/health")).status).toBe(200);
    expect((await post("/webhooks/stripe", "{}", { "stripe-signature": "t=1,v1=00" })).status).toBe(400);
  });
});

describe("licences", () => {
  it("cannot be forged or used after expiry", () => {
    const other = generateLicenceKeys();
    const forged = signLicence({ sub: "x", login: "x", plan: "pro", iat: 0, exp: 9e9 }, other.privateKey);
    expect(verifyLicence(forged, keys.publicKey)).toEqual({ ok: false, reason: "signature" });
    const real = signLicence({ sub: "x", login: "x", plan: "free", iat: 0, exp: 100 }, keys.privateKey);
    expect(verifyLicence(real, keys.publicKey, 101_000)).toEqual({ ok: false, reason: "expired" });
    const [body, sig] = real.split(".");
    const tampered = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, "base64url").toString()), plan: "pro" })).toString("base64url");
    expect(verifyLicence(`${tampered}.${sig}`, keys.publicKey, 0).ok).toBe(false);
    expect(verifyLicence("garbage", keys.publicKey).ok).toBe(false);
  });

  it("keeps Pro through a failed renewal or cancellation until the paid period ends", () => {
    const end = new Date(clock + 86400_000).toISOString();
    const sub = (status: string, e: string | null = end) => ({ id: "s", user_id: "u", provider: "stripe" as const, provider_sub_id: "p", status, current_period_end: e });
    expect(planOf([sub("active", null)], clock).plan).toBe("pro");
    expect(planOf([sub("past_due")], clock).plan).toBe("pro");
    expect(planOf([sub("canceled")], clock + 2 * 86400_000).plan).toBe("free");
    expect(planOf([sub("created", null)], clock).plan).toBe("free");
    expect(planOf([], clock).plan).toBe("free");
  });
});

describe("payments", () => {
  it("INR: Razorpay subscription with UPI Autopay; Pro and credits only after a verified webhook, applied once", async () => {
    const { token, userId } = await signIn(2000, "dev-inr");
    const r = await app.request("/billing/checkout", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ currency: "INR" }) });
    expect(await r.json() as any).toEqual({ url: "https://rzp.io/i/abc" });
    const call = world.calls.find((c) => c.url === "https://api.razorpay.com/v1/subscriptions")!;
    expect(JSON.parse(String(call.init!.body))).toMatchObject({ plan_id: "plan_pro", notes: { user_id: userId } });
    expect((await (await get("/me", token)).json() as any).plan).toBe("free"); // created, not paid

    // A forged webhook changes nothing.
    const bad = await post("/webhooks/razorpay", JSON.stringify({ event: "subscription.charged", payload: { subscription: { entity: { id: "sub_rzp_1", status: "active", notes: { user_id: userId } } } } }), { "x-razorpay-signature": "deadbeef" });
    expect(bad.status).toBe(400);
    expect((await (await get("/me", token)).json() as any).plan).toBe("free");

    const periodEnd = Math.floor(clock / 1000) + 30 * 86400;
    const sub = { id: "sub_rzp_1", status: "active", current_end: periodEnd, notes: { user_id: userId } };
    expect(await (await rzpWebhook("subscription.charged", sub, "evt_1")).json() as any).toEqual({ applied: true });
    expect(await (await rzpWebhook("subscription.charged", sub, "evt_1")).json() as any).toEqual({ applied: false }); // redelivery
    const me = await (await get("/me", token)).json() as any;
    expect(me).toMatchObject({ plan: "pro", creditsMicro: 10_000_000, periodEnd });
    const lic = verifyLicence(me.licence, keys.publicKey, clock);
    expect(lic.ok && lic.licence.plan).toBe("pro");

    // No second subscription while one renews.
    const again = await app.request("/billing/checkout", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ currency: "USD" }) });
    expect(again.status).toBe(409);

    // Cancelling stops renewal at the end of the period; Pro stays until then.
    const c = await (await app.request("/billing/cancel", { method: "POST", headers: { authorization: `Bearer ${token}` } })).json() as any;
    expect(c.cancelled).toBe(1);
    expect(JSON.parse(String(world.calls.at(-1)!.init!.body))).toEqual({ cancel_at_cycle_end: 1 });
    await rzpWebhook("subscription.cancelled", { ...sub, status: "cancelled" }, "evt_2");
    expect((await (await get("/me", token)).json() as any).plan).toBe("pro");
    clock += 31 * 86400_000;
    expect((await (await get("/me", token)).json() as any).plan).toBe("free");
    clock -= 31 * 86400_000;
  });

  it("USD: Stripe Checkout; signature, replay window and invoice credits", async () => {
    const { token, userId } = await signIn(3000, "dev-usd");
    const r = await (await app.request("/billing/checkout", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ currency: "USD" }) })).json() as any;
    expect(r.url).toBe("https://checkout.stripe.test/cs_1");
    const form = new URLSearchParams(String(world.calls.find((c) => c.url.endsWith("/checkout/sessions"))!.init!.body));
    expect(form.get("client_reference_id")).toBe(userId);
    expect(form.get("customer_email")).toBe("dev@example.test");

    const done = { id: "evt_s1", type: "checkout.session.completed", data: { object: { client_reference_id: userId, subscription: "sub_st_1" } } };
    expect((await stripeWebhook(done, { secret: "wrong" })).status).toBe(400);
    expect((await stripeWebhook(done, { t: Math.floor(clock / 1000) - 600 })).status).toBe(400); // replayed
    expect(await (await stripeWebhook(done)).json() as any).toEqual({ applied: true });
    const paid = { id: "evt_s2", type: "invoice.paid", data: { object: { id: "in_1", subscription: "sub_st_1", lines: { data: [{ period: { end: Math.floor(clock / 1000) + 30 * 86400 } }] } } } };
    expect(await (await stripeWebhook(paid)).json() as any).toEqual({ applied: true });
    expect(await (await get("/me", token)).json() as any).toMatchObject({ plan: "pro", creditsMicro: 10_000_000 });
    // A second invoice in the same period does not double the credits; a new one resets them.
    await stripeWebhook({ ...paid, id: "evt_s3" });
    expect((await (await get("/me", token)).json() as any).creditsMicro).toBe(10_000_000);
    const del = { id: "evt_s4", type: "customer.subscription.deleted", data: { object: { id: "sub_st_1", status: "canceled", metadata: { user_id: userId }, current_period_end: Math.floor(clock / 1000) - 1 } } };
    await stripeWebhook(del);
    expect((await (await get("/me", token)).json() as any).plan).toBe("free");
  });

  it("ignores webhooks for accounts that do not exist", async () => {
    const raw = await rzpWebhook("subscription.charged", { id: "sub_x", status: "active", notes: { user_id: "not-a-user" } }, "evt_x");
    expect(await raw.json() as any).toEqual({ applied: false });
  });
});

describe("managed credits", () => {
  async function proUser(gid: number) {
    const u = await signIn(gid, `dev-${gid}`);
    await rzpWebhook("subscription.charged", { id: `sub_${gid}`, status: "active", current_end: Math.floor(clock / 1000) + 86400 * 30, notes: { user_id: u.userId } }, `evt_${gid}`);
    return u;
  }
  const ask = (token: string, body: Record<string, unknown> = { model: "claude-opus-5-5", max_tokens: 10, messages: [] }, path = "/v1/messages") =>
    app.request(path, { method: "POST", headers: { "x-api-key": token, "content-type": "application/json", "anthropic-version": "2023-06-01" }, body: JSON.stringify(body) });

  it("is Pro only", async () => {
    const { token } = await signIn(4000, "free-dev");
    const r = await ask(token);
    expect(r.status).toBe(403);
    expect((await r.json() as any).error.message).toMatch(/Pro/);
  });

  it("passes requests through with the server's key and debits the usage", async () => {
    const { token, userId } = await proUser(5000);
    const r = await ask(token);
    expect(r.status).toBe(200);
    expect((await r.json() as any).content[0].text).toBe("hi");
    const up = world.calls.at(-1)!;
    expect((up.init!.headers as Record<string, string>)["x-api-key"]).toBe(cfg.anthropic!.key);
    expect(JSON.stringify(up.init!.headers)).not.toContain(token);
    // 1000 in at $4/M + 500 out at $20/M = 4000 + 10000 micro-dollars.
    expect((await (await get("/me", token)).json() as any).creditsMicro).toBe(10_000_000 - 14_000);
    const ledger = await db.query("select * from credit_ledger where user_id = $1 and reason = 'model use'", [userId]);
    expect(ledger).toHaveLength(1);
    expect(JSON.stringify(ledger)).not.toContain("hi"); // usage numbers only
  });

  it("reads usage from a stream without changing it", async () => {
    const { token } = await proUser(5100);
    world.anthropicStream = true;
    const r = await ask(token, { model: "claude-sonnet-5-5", max_tokens: 10, stream: true, messages: [] });
    const text = await r.text();
    world.anthropicStream = false;
    expect(text).toContain('"text":"hi"');
    // 1000 in at $2 + 2000 cache reads at $0.10 + 500 out at $10 = 2000 + 200 + 5000.
    await new Promise((res) => setTimeout(res, 20));
    expect((await (await get("/me", token)).json() as any).creditsMicro).toBe(10_000_000 - 7_200);
  });

  it("refuses unknown models, and stops when credits run out", async () => {
    const { token, userId } = await proUser(5200);
    expect((await ask(token, { model: "claude-old-1", messages: [] })).status).toBe(400);
    await db.query("update credits set balance_micro = 0 where user_id = $1", [userId]);
    const r = await ask(token);
    expect(r.status).toBe(402);
    expect((await r.json() as any).error.message).toMatch(/used up/);
    expect((await ask(token, { model: "claude-opus-5-5", messages: [] }, "/v1/messages/count_tokens")).status).toBe(200);
  });

  it("refuses premium options the credits do not cover", async () => {
    const { token } = await proUser(5300);
    const r = await ask(token, { model: "claude-opus-5-5", speed: "fast", max_tokens: 10, messages: [] });
    expect(r.status).toBe(400);
    expect((await r.json() as any).error.message).toMatch(/Fast mode/);
  });

  it("prices tokens per model", () => {
    expect(costMicro("claude-sonnet-5-5", { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, webSearches: 3 })).toBe(30_000);
    expect(costMicro("claude-haiku-5-5", { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 })).toBe(100_000);
    expect(costMicro("unknown", { input: 5, output: 5, cacheRead: 0, cacheWrite: 0 })).toBe(0);
  });

  it("tap handles events split across chunks", async () => {
    let got: unknown;
    const tap = usageTap((u) => {
      got = u;
    });
    const w = tap.writable.getWriter();
    const read = new Response(tap.readable).text();
    const enc = new TextEncoder();
    await w.write(enc.encode('data: {"type":"message_start","message":{"usage":{"input_'));
    await w.write(enc.encode('tokens":7}}}\n\ndata: {"type":"message_delta","usage":{"output_tokens":3}}\n'));
    await w.close();
    await read;
    expect(got).toEqual({ input: 7, output: 3, cacheRead: 0, cacheWrite: 0, webSearches: 0 });
  });
});

describe("your data (DPDP)", () => {
  it("exports everything held about you, and deletes it all, cancelling payments", async () => {
    const { token, userId } = await signIn(6000, "dev-delete");
    await rzpWebhook("subscription.charged", { id: "sub_del", status: "active", current_end: Math.floor(clock / 1000) + 86400, notes: { user_id: userId } }, "evt_del");
    await app.request("/sync/ledger", { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ concepts: { "jwt expiry": { right: 2 } } }) });
    const ex = await (await get("/me/export", token)).json() as any;
    expect(ex.account).toMatchObject({ login: "dev-delete", consent_version: cfg.consentVersion });
    expect(ex.subscriptions).toHaveLength(1);
    expect(ex.recapLedger.data.concepts).toHaveProperty("jwt expiry");

    const r = await app.request("/me", { method: "DELETE", headers: { authorization: `Bearer ${token}` } });
    expect(await r.json() as any).toEqual({ deleted: true });
    expect(JSON.parse(String(world.calls.at(-1)!.init!.body))).toEqual({ cancel_at_cycle_end: 0 });
    for (const t of ["users", "sessions", "subscriptions", "credits", "credit_ledger", "ledger_sync"]) {
      expect(await db.query(`select 1 from ${t} where ${t === "users" ? "id" : "user_id"} = $1`, [userId])).toHaveLength(0);
    }
    expect((await get("/me", token)).status).toBe(401);
  });

  it("takes crash reports without an account, validates them, and drops them after 90 days", async () => {
    const report = { id: "x", at: "", version: "0.5.0", platform: "win32", arch: "x64", where: "renderer", message: "boom", stack: "at <project>/a.ts" };
    expect((await post("/crash", report)).status).toBe(201);
    expect((await post("/crash", { ...report, where: "elsewhere" })).status).toBe(400);
    expect((await post("/crash", "x".repeat(20_000))).status).toBe(413);
    await db.query("update crash_reports set received_at = now() - interval '91 days'");
    await housekeeping(db);
    expect(await db.query("select 1 from crash_reports")).toHaveLength(0);
  });
});
