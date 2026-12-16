import { createHmac, timingSafeEqual } from "node:crypto";
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import { firstDelivery, grantCredits, upsertSubscription, userForSubscription } from "./store.ts";

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * Pro billing. India pays in INR through Razorpay (UPI Autopay mandate or card);
 * everyone else in USD through Stripe Checkout. The server never sees card or
 * UPI details: both providers host the payment page. Webhooks are verified
 * (HMAC), applied once (event ids), and are the only thing that changes a plan.
 */
export class Billing {
  constructor(
    private db: Db,
    private cfg: Config,
    private fetch: Fetch,
    private now: () => number = Date.now,
  ) {}

  providers(): { razorpay: boolean; stripe: boolean } {
    return { razorpay: !!this.cfg.razorpay, stripe: !!this.cfg.stripe };
  }

  /** A hosted checkout page for this person. */
  async checkout(user: { id: string; email: string | null }, currency: "INR" | "USD"): Promise<{ url: string }> {
    if (currency === "INR") {
      const rp = this.cfg.razorpay;
      if (!rp) throw new BillingError(503, "Payments in INR are not set up on this server yet.");
      const res = await this.fetch("https://api.razorpay.com/v1/subscriptions", {
        method: "POST",
        headers: { authorization: `Basic ${Buffer.from(`${rp.keyId}:${rp.keySecret}`).toString("base64")}`, "content-type": "application/json" },
        // 120 monthly cycles: the mandate stays until the person cancels.
        body: JSON.stringify({ plan_id: rp.planId, total_count: 120, customer_notify: 1, notes: { user_id: user.id } }),
      });
      const body = (await res.json().catch(() => ({}))) as { id?: string; short_url?: string; status?: string };
      if (!res.ok || !body.id || !body.short_url) throw new BillingError(502, "Razorpay did not create the subscription. Try again in a minute.");
      await upsertSubscription(this.db, { userId: user.id, provider: "razorpay", providerSubId: body.id, status: body.status ?? "created", periodEnd: null });
      return { url: body.short_url };
    }
    const st = this.cfg.stripe;
    if (!st) throw new BillingError(503, "Payments in USD are not set up on this server yet.");
    const form = new URLSearchParams({
      mode: "subscription",
      "line_items[0][price]": st.priceId,
      "line_items[0][quantity]": "1",
      success_url: `${this.cfg.publicUrl}/billing/done`,
      cancel_url: `${this.cfg.publicUrl}/billing/cancelled`,
      client_reference_id: user.id,
      "subscription_data[metadata][user_id]": user.id,
    });
    if (user.email) form.set("customer_email", user.email);
    const res = await this.fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: { authorization: `Bearer ${st.secretKey}`, "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    const body = (await res.json().catch(() => ({}))) as { url?: string };
    if (!res.ok || !body.url) throw new BillingError(502, "Stripe did not create a checkout page. Try again in a minute.");
    return { url: body.url };
  }

  /** Stop renewing. Pro stays until the end of the paid period. `now` cancels at once (account deletion). */
  async cancel(sub: { provider: "razorpay" | "stripe"; provider_sub_id: string }, now = false): Promise<void> {
    if (sub.provider === "razorpay" && this.cfg.razorpay) {
      const rp = this.cfg.razorpay;
      const res = await this.fetch(`https://api.razorpay.com/v1/subscriptions/${encodeURIComponent(sub.provider_sub_id)}/cancel`, {
        method: "POST",
        headers: { authorization: `Basic ${Buffer.from(`${rp.keyId}:${rp.keySecret}`).toString("base64")}`, "content-type": "application/json" },
        body: JSON.stringify({ cancel_at_cycle_end: now ? 0 : 1 }),
      });
      if (!res.ok) throw new BillingError(502, "Razorpay did not cancel the subscription. Try again, or cancel it from the Razorpay mail.");
    } else if (sub.provider === "stripe" && this.cfg.stripe) {
      const url = `https://api.stripe.com/v1/subscriptions/${encodeURIComponent(sub.provider_sub_id)}`;
      const res = await this.fetch(url, {
        method: now ? "DELETE" : "POST",
        headers: { authorization: `Bearer ${this.cfg.stripe.secretKey}`, "content-type": "application/x-www-form-urlencoded" },
        ...(now ? {} : { body: "cancel_at_period_end=true" }),
      });
      if (!res.ok) throw new BillingError(502, "Stripe did not cancel the subscription. Try again in a minute.");
    }
  }

  // ---------- webhooks ----------

  async razorpayWebhook(raw: string, signature: string | undefined, eventId: string | undefined): Promise<{ status: number; applied: boolean }> {
    const rp = this.cfg.razorpay;
    if (!rp) return { status: 404, applied: false };
    const want = createHmac("sha256", rp.webhookSecret).update(raw).digest("hex");
    if (!signature || !safeEqual(signature, want)) return { status: 400, applied: false };
    const evt = JSON.parse(raw) as { event?: string; created_at?: number; payload?: { subscription?: { entity?: RzpSub }; payment?: { entity?: { id?: string } } } };
    const id = eventId ?? `${evt.event}:${evt.payload?.subscription?.entity?.id}:${evt.payload?.payment?.entity?.id ?? evt.created_at}`;
    if (!(await firstDelivery(this.db, "razorpay", id))) return { status: 200, applied: false };
    const sub = evt.payload?.subscription?.entity;
    if (!sub?.id || !evt.event?.startsWith("subscription.")) return { status: 200, applied: false };
    const userId = sub.notes?.user_id ?? (await userForSubscription(this.db, "razorpay", sub.id));
    if (!userId || !(await this.userExists(userId))) return { status: 200, applied: false };
    const periodEnd = sub.current_end ? new Date(sub.current_end * 1000) : null;
    await upsertSubscription(this.db, { userId, provider: "razorpay", providerSubId: sub.id, status: sub.status ?? evt.event.slice(13), periodEnd });
    if (evt.event === "subscription.charged" || evt.event === "subscription.activated") {
      await grantCredits(this.db, userId, this.cfg.proMonthlyCreditMicro, `razorpay:${sub.id}:${sub.current_end ?? evt.created_at}`);
    }
    return { status: 200, applied: true };
  }

  async stripeWebhook(raw: string, header: string | undefined): Promise<{ status: number; applied: boolean }> {
    const st = this.cfg.stripe;
    if (!st) return { status: 404, applied: false };
    if (!header || !verifyStripe(raw, header, st.webhookSecret, this.now())) return { status: 400, applied: false };
    const evt = JSON.parse(raw) as { id?: string; type?: string; data?: { object?: Record<string, unknown> } };
    if (!evt.id || !(await firstDelivery(this.db, "stripe", evt.id))) return { status: 200, applied: false };
    const o = (evt.data?.object ?? {}) as Record<string, any>;
    switch (evt.type) {
      case "checkout.session.completed": {
        const userId = o.client_reference_id as string | undefined;
        if (!userId || typeof o.subscription !== "string" || !(await this.userExists(userId))) return { status: 200, applied: false };
        await upsertSubscription(this.db, { userId, provider: "stripe", providerSubId: o.subscription, status: "active", periodEnd: null });
        return { status: 200, applied: true };
      }
      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted": {
        const userId = (o.metadata?.user_id as string | undefined) ?? (await userForSubscription(this.db, "stripe", o.id));
        if (!userId || !(await this.userExists(userId))) return { status: 200, applied: false };
        // Newer API versions keep the period on the subscription item.
        const end = (o.current_period_end ?? o.items?.data?.[0]?.current_period_end) as number | undefined;
        await upsertSubscription(this.db, { userId, provider: "stripe", providerSubId: o.id, status: o.status ?? "canceled", periodEnd: end ? new Date(end * 1000) : null });
        return { status: 200, applied: true };
      }
      case "invoice.paid": {
        const subId = (o.subscription ?? o.parent?.subscription_details?.subscription) as string | undefined;
        if (!subId) return { status: 200, applied: false };
        const userId = (await userForSubscription(this.db, "stripe", subId)) ?? (o.parent?.subscription_details?.metadata?.user_id as string | undefined);
        if (!userId || !(await this.userExists(userId))) return { status: 200, applied: false };
        const end = (o.lines?.data?.[0]?.period?.end ?? o.period_end) as number | undefined;
        if (end) await upsertSubscription(this.db, { userId, provider: "stripe", providerSubId: subId, status: "active", periodEnd: new Date(end * 1000) });
        await grantCredits(this.db, userId, this.cfg.proMonthlyCreditMicro, `stripe:${o.id}`);
        return { status: 200, applied: true };
      }
    }
    return { status: 200, applied: false };
  }

  private async userExists(id: string): Promise<boolean> {
    return (await this.db.query("select 1 from users where id = $1", [id])).length === 1;
  }
}

interface RzpSub {
  id?: string;
  status?: string;
  current_end?: number;
  notes?: { user_id?: string };
}

export class BillingError extends Error {
  constructor(
    readonly status: 502 | 503 | 400,
    message: string,
  ) {
    super(message);
  }
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Stripe-Signature: t=<unix>,v1=<hex hmac of "t.body">. Rejects replays older than five minutes. */
export function verifyStripe(raw: string, header: string, secret: string, now: number, toleranceS = 300): boolean {
  const parts = Object.fromEntries(header.split(",").map((kv) => kv.split("=", 2) as [string, string]));
  const t = Number(parts.t);
  if (!t || Math.abs(now / 1000 - t) > toleranceS) return false;
  const want = createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex");
  return header
    .split(",")
    .filter((kv) => kv.startsWith("v1="))
    .some((kv) => safeEqual(kv.slice(3), want));
}
