import { randomUUID } from "node:crypto";
import { LICENCE_TTL_SECONDS, signLicence } from "@workbench/licence";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { Billing, BillingError, type Fetch } from "./billing.ts";
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import { proxyMessages } from "./proxy.ts";
import { RateLimiter } from "./ratelimit.ts";
import { balance, createSession, endSession, planOf, subscriptionsOf, upsertUser, userForToken, type User } from "./store.ts";

export interface Deps {
  db: Db;
  cfg: Config;
  fetch?: Fetch;
  now?: () => number;
}

type Env = { Variables: { user: User; token: string } };

const page = (title: string, text: string) =>
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>` +
  `<body style="font:16px/1.5 ui-monospace,monospace;max-width:36em;margin:15vh auto;padding:0 1em;color:#1c1b19;background:#f6f3ec">` +
  `<p style="letter-spacing:.08em;font-size:12px">WORKBENCH</p><h1 style="font-weight:500">${title}</h1><p>${text}</p></body>`;

export function createApp(deps: Deps): Hono<Env> {
  const { db, cfg } = deps;
  const fetch = deps.fetch ?? globalThis.fetch;
  const now = deps.now ?? Date.now;
  const billing = new Billing(db, cfg, fetch, now);
  const limits = { auth: new RateLimiter(20, 60_000, now), poll: new RateLimiter(30, 60_000, now), crash: new RateLimiter(10, 3600_000, now), api: new RateLimiter(120, 60_000, now) };
  const app = new Hono<Env>();

  app.use(secureHeaders());
  // Nothing here is meant for a browser except the two plain return pages.
  app.onError((err, c) => {
    if (err instanceof BillingError) return c.json({ error: err.message }, err.status);
    if (err instanceof HTTPException) return c.json({ error: err.status === 413 ? "Too large." : "Bad request." }, err.status);
    console.error(`[${c.req.method} ${c.req.path}] ${err.name}`); // never the body or the message: either could hold user data
    return c.json({ error: "Something went wrong on the Workbench server." }, 500);
  });
  // The left of X-Forwarded-For is whatever the client sent; only the entry our host's proxy appended (the last) can be trusted.
  const ip = (c: Context) => c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim() || "local";

  app.get("/health", (c) => c.json({ ok: true }));

  // ---------- sign-in: GitHub device flow, run by the server ----------
  app.post("/auth/device/start", bodyLimit({ maxSize: 4096 }), async (c) => {
    if (!limits.auth.take(ip(c))) return c.json({ error: "Too many sign-in attempts. Wait a minute." }, 429);
    const body = (await c.req.json().catch(() => ({}))) as { consentVersion?: string; device?: string };
    if (body.consentVersion !== cfg.consentVersion) return c.json({ error: "Read and accept the current privacy notice and terms first.", consentVersion: cfg.consentVersion }, 409);
    const res = await fetch("https://github.com/login/device/code", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ client_id: cfg.githubClientId, scope: "read:user user:email" }),
    });
    const gh = (await res.json().catch(() => ({}))) as { device_code?: string; user_code?: string; verification_uri?: string; expires_in?: number; interval?: number };
    if (!res.ok || !gh.device_code || !gh.user_code) return c.json({ error: "GitHub did not start the sign-in. Try again." }, 502);
    const id = randomUUID();
    const expiresIn = gh.expires_in ?? 900;
    await db.query("insert into device_auth (id, github_device_code, consent_version, device, expires_at, interval_s) values ($1, $2, $3, $4, to_timestamp($5), $6)", [
      id,
      gh.device_code,
      cfg.consentVersion,
      String(body.device ?? "").slice(0, 80),
      Math.floor(now() / 1000) + expiresIn,
      gh.interval ?? 5,
    ]);
    return c.json({ id, userCode: gh.user_code, verificationUri: gh.verification_uri ?? "https://github.com/login/device", interval: gh.interval ?? 5, expiresIn });
  });

  app.post("/auth/device/poll", bodyLimit({ maxSize: 1024 }), async (c) => {
    if (!limits.poll.take(ip(c))) return c.json({ state: "slow_down" });
    const { id } = (await c.req.json().catch(() => ({}))) as { id?: string };
    const row = (await db.query<{ github_device_code: string; consent_version: string; device: string; expired: boolean }>(
      "select github_device_code, consent_version, device, expires_at < to_timestamp($2) as expired from device_auth where id = $1",
      [String(id ?? ""), Math.floor(now() / 1000)],
    ))[0];
    if (!row) return c.json({ state: "expired" });
    if (row.expired) {
      await db.query("delete from device_auth where id = $1", [id]);
      return c.json({ state: "expired" });
    }
    const res = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ client_id: cfg.githubClientId, device_code: row.github_device_code, grant_type: "urn:ietf:params:oauth:grant-type:device_code" }),
    });
    const tok = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string };
    if (!tok.access_token) {
      if (tok.error === "authorization_pending") return c.json({ state: "pending" });
      if (tok.error === "slow_down") return c.json({ state: "slow_down" });
      await db.query("delete from device_auth where id = $1", [id]);
      return c.json({ state: tok.error === "access_denied" ? "denied" : "expired" });
    }
    // The GitHub token is used for these two reads and then dropped; it is never stored.
    const gh = { authorization: `Bearer ${tok.access_token}`, accept: "application/vnd.github+json", "user-agent": "workbench-server" };
    const me = (await (await fetch("https://api.github.com/user", { headers: gh })).json()) as { id?: number; login?: string };
    if (!me.id || !me.login) return c.json({ error: "GitHub did not return your account." }, 502);
    const emails = (await (await fetch("https://api.github.com/user/emails", { headers: gh })).json().catch(() => [])) as { email: string; primary: boolean; verified: boolean }[];
    const email = Array.isArray(emails) ? (emails.find((e) => e.primary && e.verified)?.email ?? null) : null;
    const user = await upsertUser(db, { githubId: me.id, login: me.login, email, consentVersion: row.consent_version });
    await db.query("delete from device_auth where id = $1", [id]);
    const token = await createSession(db, user.id, row.device);
    return c.json({ state: "done", token, ...(await account(user)) });
  });

  // ---------- everything below needs a session ----------
  const authed = new Hono<Env>();
  authed.use(async (c, next) => {
    const auth = c.req.header("authorization");
    const token = auth?.startsWith("Bearer ") ? auth.slice(7) : (c.req.header("x-api-key") ?? "");
    const user = token ? await userForToken(db, token) : null;
    if (!user) return c.json({ type: "error", error: { type: "authentication_error", message: "Sign in to Workbench again." } }, 401);
    if (!limits.api.take(user.id)) return c.json({ type: "error", error: { type: "rate_limit_error", message: "Too many requests. Wait a minute." } }, 429);
    c.set("user", user);
    c.set("token", token);
    await next();
  });

  async function account(user: User) {
    const subs = await subscriptionsOf(db, user.id);
    const { plan, periodEnd } = planOf(subs, now());
    const iat = Math.floor(now() / 1000);
    const licence = signLicence({ sub: user.id, login: user.login, plan, iat, exp: iat + LICENCE_TTL_SECONDS, ...(periodEnd ? { periodEnd } : {}) }, cfg.licencePrivateKey);
    return {
      user: { id: user.id, login: user.login, email: user.email },
      plan,
      periodEnd: periodEnd ?? null,
      renews: subs.some((s) => s.status === "active" || s.status === "trialing"),
      creditsMicro: plan === "pro" ? await balance(db, user.id) : 0,
      licence,
      payments: billing.providers(),
    };
  }

  authed.get("/me", async (c) => c.json(await account(c.get("user"))));

  authed.post("/auth/logout", async (c) => {
    await endSession(db, c.get("token"));
    return c.json({ ok: true });
  });

  authed.post("/billing/checkout", bodyLimit({ maxSize: 1024 }), async (c) => {
    const { currency } = (await c.req.json().catch(() => ({}))) as { currency?: string };
    if (currency !== "INR" && currency !== "USD") return c.json({ error: "Pick INR or USD." }, 400);
    const acct = await account(c.get("user"));
    if (acct.plan === "pro" && acct.renews) return c.json({ error: "You already have Pro." }, 409);
    return c.json(await billing.checkout(c.get("user"), currency));
  });

  authed.post("/billing/cancel", async (c) => {
    const subs = (await subscriptionsOf(db, c.get("user").id)).filter((s) => s.status === "active" || s.status === "trialing" || s.status === "authenticated");
    for (const s of subs) await billing.cancel(s);
    return c.json({ cancelled: subs.length, ...(await account(c.get("user"))) });
  });

  // Recap's concept ledger: names and counts, never code.
  authed.get("/sync/ledger", async (c) => {
    const r = await db.query<{ data: unknown; updated_at: string }>("select data, updated_at from ledger_sync where user_id = $1", [c.get("user").id]);
    return c.json(r[0] ?? { data: null, updated_at: null });
  });
  authed.put("/sync/ledger", bodyLimit({ maxSize: 256 * 1024 }), async (c) => {
    if ((await account(c.get("user"))).plan !== "pro") return c.json({ error: "Syncing Recap history comes with Pro." }, 403);
    const data = (await c.req.json().catch(() => null)) as { concepts?: unknown } | null;
    if (!data || typeof data !== "object" || !data.concepts || typeof data.concepts !== "object") return c.json({ error: "Send the ledger as { concepts }." }, 400);
    await db.query("insert into ledger_sync (user_id, data) values ($1, $2) on conflict (user_id) do update set data = excluded.data, updated_at = now()", [c.get("user").id, JSON.stringify(data)]);
    return c.json({ ok: true });
  });

  // DPDP Act: the right to access (s.11) and to erasure (s.12).
  authed.get("/me/export", async (c) => {
    const id = c.get("user").id;
    const q = (sql: string) => db.query(sql, [id]);
    return c.json({
      exportedAt: new Date(now()).toISOString(),
      account: (await q("select id, github_id, login, email, created_at, consent_version, consent_at from users where id = $1"))[0],
      sessions: await q("select device, created_at, last_used_at, expires_at from sessions where user_id = $1"),
      subscriptions: await q("select provider, provider_sub_id, status, current_period_end, created_at, updated_at from subscriptions where user_id = $1"),
      credits: await q("select balance_micro, granted_for from credits where user_id = $1"),
      creditUse: await q("select delta_micro, reason, model, input_tokens, output_tokens, at from credit_ledger where user_id = $1 order by at"),
      recapLedger: (await q("select data, updated_at from ledger_sync where user_id = $1"))[0] ?? null,
      note: "Workbench's server never receives your code, diffs, prompts or model output. Crash reports are not linked to accounts.",
    });
  });
  authed.delete("/me", async (c) => {
    const user = c.get("user");
    const subs = (await subscriptionsOf(db, user.id)).filter((s) => !["cancelled", "canceled", "completed", "expired"].includes(s.status));
    for (const s of subs) {
      // A subscription that can still charge must be cancelled first; one that never started may not be cancellable.
      const charging = ["active", "trialing", "authenticated", "pending", "past_due", "halted"].includes(s.status);
      await billing.cancel(s, true).catch((e) => {
        if (charging) throw e;
      });
    }
    await db.query("delete from users where id = $1", [user.id]); // sessions, subscriptions, credits, ledger cascade
    return c.json({ deleted: true });
  });

  // Managed credits (Pro): Anthropic-compatible, authenticated by the Workbench session as x-api-key.
  for (const path of ["/v1/messages", "/v1/messages/count_tokens"] as const) {
    authed.post(path, async (c) => {
      const pro = (await account(c.get("user"))).plan === "pro";
      return proxyMessages(c.req.raw, { db, cfg, fetch, userId: c.get("user").id, pro, path });
    });
  }

  // ---------- no session ----------
  app.post("/webhooks/razorpay", bodyLimit({ maxSize: 256 * 1024 }), async (c) => {
    const r = await billing.razorpayWebhook(await c.req.text(), c.req.header("x-razorpay-signature"), c.req.header("x-razorpay-event-id"));
    return c.json({ applied: r.applied }, r.status as 200);
  });
  app.post("/webhooks/stripe", bodyLimit({ maxSize: 256 * 1024 }), async (c) => {
    const r = await billing.stripeWebhook(await c.req.text(), c.req.header("stripe-signature"));
    return c.json({ applied: r.applied }, r.status as 200);
  });
  app.get("/billing/done", (c) => c.html(page("Payment received", "Go back to Workbench. Pro turns on within a minute, once the payment provider confirms.")));
  app.get("/billing/cancelled", (c) => c.html(page("No payment made", "Nothing was charged. You can close this tab and go back to Workbench.")));

  // Opt-in crash reports, already scrubbed by the app. Not tied to an account or kept with the IP.
  app.post("/crash", bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    if (!limits.crash.take(ip(c))) return c.json({ error: "Too many reports." }, 429);
    const r = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const str = (k: string, max: number) => (typeof r?.[k] === "string" ? (r[k] as string).slice(0, max) : null);
    const fields = { version: str("version", 40), platform: str("platform", 20), arch: str("arch", 20), where: str("where", 20), message: str("message", 1000), stack: str("stack", 8000) };
    if (Object.values(fields).some((v) => v === null) || !["main", "renderer", "window", "child"].includes(fields.where!)) return c.json({ error: "Not a crash report." }, 400);
    await db.query('insert into crash_reports (id, version, platform, arch, "where", message, stack) values ($1, $2, $3, $4, $5, $6, $7)', [
      randomUUID(),
      fields.version,
      fields.platform,
      fields.arch,
      fields.where,
      fields.message,
      fields.stack,
    ]);
    return c.json({ ok: true }, 201);
  });

  app.route("/", authed);
  app.notFound((c) => c.json({ error: "Not found." }, 404));
  return app;
}

/** Daily: drop expired sign-ins and sessions, and crash reports older than 90 days. */
export async function housekeeping(db: Db): Promise<void> {
  await db.query("delete from device_auth where expires_at < now()");
  await db.query("delete from sessions where expires_at < now()");
  await db.query("delete from crash_reports where received_at < now() - interval '90 days'");
}
