/** Server settings, all from the environment. Secrets are read here and passed down; nothing logs them. */
export interface Config {
  /** Where this server is reachable, for checkout return pages. */
  publicUrl: string;
  /** Ed25519 private key (PEM) that signs licences. The app holds the public half. */
  licencePrivateKey: string;
  /** GitHub OAuth app client id; sign-in uses GitHub's device flow, so no client secret is needed. */
  githubClientId: string;
  /** Version of the privacy notice and terms a person accepts when signing in. */
  consentVersion: string;
  anthropic?: { key: string; url: string };
  /** Pro's monthly managed credits, in millionths of a dollar. */
  proMonthlyCreditMicro: number;
  razorpay?: { keyId: string; keySecret: string; webhookSecret: string; planId: string };
  stripe?: { secretKey: string; webhookSecret: string; priceId: string };
}

/** Prices in US dollars per million tokens, which is also micro-dollars per token. Only these models go through the proxy. */
export const PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};

export const CONSENT_VERSION = "2026-12-16";

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): Config {
  const need = (k: string) => {
    const v = env[k];
    if (!v) throw new Error(`Set ${k}.`);
    return v;
  };
  const all = (...ks: string[]) => ks.every((k) => !!env[k]);
  return {
    publicUrl: (env.WB_PUBLIC_URL ?? "http://localhost:8787").replace(/\/$/, ""),
    licencePrivateKey: need("WB_LICENCE_PRIVATE_KEY").replace(/\\n/g, "\n"),
    githubClientId: need("WB_GITHUB_CLIENT_ID"),
    consentVersion: env.WB_CONSENT_VERSION ?? CONSENT_VERSION,
    anthropic: env.ANTHROPIC_API_KEY ? { key: env.ANTHROPIC_API_KEY, url: (env.WB_ANTHROPIC_URL ?? "https://api.anthropic.com").replace(/\/$/, "") } : undefined,
    proMonthlyCreditMicro: Math.round(Number(env.WB_PRO_CREDIT_USD ?? "10") * 1_000_000),
    razorpay: all("RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RAZORPAY_WEBHOOK_SECRET", "RAZORPAY_PLAN_ID")
      ? { keyId: env.RAZORPAY_KEY_ID!, keySecret: env.RAZORPAY_KEY_SECRET!, webhookSecret: env.RAZORPAY_WEBHOOK_SECRET!, planId: env.RAZORPAY_PLAN_ID! }
      : undefined,
    stripe: all("STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_PRICE_ID")
      ? { secretKey: env.STRIPE_SECRET_KEY!, webhookSecret: env.STRIPE_WEBHOOK_SECRET!, priceId: env.STRIPE_PRICE_ID! }
      : undefined,
  };
}
