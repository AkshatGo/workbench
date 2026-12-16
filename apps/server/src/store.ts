import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Plan } from "@workbench/core/licence";
import type { Db } from "./db.ts";

export interface User {
  id: string;
  github_id: number;
  login: string;
  email: string | null;
  created_at: string;
  consent_version: string;
  consent_at: string;
}

export interface Subscription {
  id: string;
  user_id: string;
  provider: "razorpay" | "stripe";
  provider_sub_id: string;
  status: string;
  current_period_end: string | null;
}

const SESSION_DAYS = 180;
export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

export async function upsertUser(db: Db, u: { githubId: number; login: string; email: string | null; consentVersion: string }): Promise<User> {
  const rows = await db.query<User>(
    `insert into users (id, github_id, login, email, consent_version, consent_at) values ($1, $2, $3, $4, $5, now())
     on conflict (github_id) do update set login = excluded.login, email = coalesce(excluded.email, users.email),
       consent_version = excluded.consent_version, consent_at = case when users.consent_version = excluded.consent_version then users.consent_at else now() end
     returning *`,
    [randomUUID(), u.githubId, u.login, u.email, u.consentVersion],
  );
  return rows[0]!;
}

/** A new session token. Only its hash is stored. */
export async function createSession(db: Db, userId: string, device: string): Promise<string> {
  const token = `wbs_${randomBytes(32).toString("base64url")}`;
  await db.query("insert into sessions (token_hash, user_id, device, expires_at) values ($1, $2, $3, now() + make_interval(days => $4))", [hashToken(token), userId, device.slice(0, 80), SESSION_DAYS]);
  return token;
}

export async function userForToken(db: Db, token: string): Promise<User | null> {
  if (!/^wbs_[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const rows = await db.query<User>(
    `update sessions set last_used_at = now() where token_hash = $1 and expires_at > now()
     returning (select row_to_json(u) from users u where u.id = sessions.user_id) as u`,
    [hashToken(token)],
  );
  const u = (rows[0] as unknown as { u: User | null } | undefined)?.u;
  return u ?? null;
}

export async function endSession(db: Db, token: string): Promise<void> {
  await db.query("delete from sessions where token_hash = $1", [hashToken(token)]);
}

export async function subscriptionsOf(db: Db, userId: string): Promise<Subscription[]> {
  return db.query<Subscription>("select id, user_id, provider, provider_sub_id, status, current_period_end from subscriptions where user_id = $1 order by updated_at desc", [userId]);
}

const LIVE = new Set(["active", "trialing"]);
/** Grace: a failed renewal or a cancellation keeps Pro until the paid period ends. */
const GRACE = new Set(["pending", "past_due", "halted", "cancelled", "canceled", "unpaid"]);

export function planOf(subs: Subscription[], now = Date.now()): { plan: Plan; periodEnd?: number } {
  for (const s of subs) {
    const end = s.current_period_end ? new Date(s.current_period_end).getTime() : 0;
    if (LIVE.has(s.status) || (GRACE.has(s.status) && end > now)) return { plan: "pro", ...(end ? { periodEnd: Math.floor(end / 1000) } : {}) };
  }
  return { plan: "free" };
}

export async function upsertSubscription(
  db: Db,
  s: { userId: string; provider: Subscription["provider"]; providerSubId: string; status: string; periodEnd: Date | null },
): Promise<void> {
  await db.query(
    `insert into subscriptions (id, user_id, provider, provider_sub_id, status, current_period_end) values ($1, $2, $3, $4, $5, $6)
     on conflict (provider, provider_sub_id) do update set status = excluded.status,
       current_period_end = coalesce(excluded.current_period_end, subscriptions.current_period_end), updated_at = now()`,
    [randomUUID(), s.userId, s.provider, s.providerSubId, s.status, s.periodEnd],
  );
}

export async function userForSubscription(db: Db, provider: string, providerSubId: string): Promise<string | null> {
  const r = await db.query<{ user_id: string }>("select user_id from subscriptions where provider = $1 and provider_sub_id = $2", [provider, providerSubId]);
  return r[0]?.user_id ?? null;
}

/** True the first time an event id is seen; webhooks are applied once even when delivered twice. */
export async function firstDelivery(db: Db, provider: string, eventId: string): Promise<boolean> {
  const r = await db.query("insert into webhook_events (provider, event_id) values ($1, $2) on conflict do nothing returning event_id", [provider, eventId]);
  return r.length === 1;
}

export async function balance(db: Db, userId: string): Promise<number> {
  const r = await db.query<{ balance_micro: string | number }>("select balance_micro from credits where user_id = $1", [userId]);
  return Number(r[0]?.balance_micro ?? 0);
}

/** Set this period's credits (they do not roll over). Once per period. */
export async function grantCredits(db: Db, userId: string, micro: number, period: string): Promise<boolean> {
  return db.tx(async (t) => {
    const r = await t.query<{ granted_for: string }>(
      `insert into credits (user_id, balance_micro, granted_for) values ($1, $2, $3)
       on conflict (user_id) do update set balance_micro = excluded.balance_micro, granted_for = excluded.granted_for
       where credits.granted_for <> excluded.granted_for
       returning granted_for`,
      [userId, micro, period],
    );
    if (!r.length) return false;
    await t.query("insert into credit_ledger (user_id, delta_micro, reason) values ($1, $2, $3)", [userId, micro, `monthly grant ${period}`]);
    return true;
  });
}

export async function debit(db: Db, userId: string, micro: number, use: { model: string; input: number; output: number }): Promise<void> {
  await db.tx(async (t) => {
    await t.query("update credits set balance_micro = balance_micro - $2 where user_id = $1", [userId, micro]);
    await t.query("insert into credit_ledger (user_id, delta_micro, reason, model, input_tokens, output_tokens) values ($1, $2, 'model use', $3, $4, $5)", [userId, -micro, use.model, use.input, use.output]);
  });
}
