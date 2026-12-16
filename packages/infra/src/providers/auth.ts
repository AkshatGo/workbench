import { randomBytes } from "node:crypto";
import type { Provider } from "./provider.ts";
import type { ProvisionPlan } from "../types.ts";

/**
 * Auth runs in the developer's own app (Auth.js for Next.js, their framework's
 * sessions for Python), so there is no account to create: Workbench makes the
 * signing secret locally and says exactly which OAuth keys only they can get.
 */
export const auth: Provider = {
  info: { id: "auth", name: "Auth (Auth.js / sessions)", kind: "auth", freeTier: "Runs in your app; no service, no cost." },
  async verify() {
    return { name: "local" };
  },
  plans(ctx) {
    const js = ctx.language === "javascript";
    const key = js ? "AUTH_SECRET" : "SECRET_KEY";
    const reads = ctx.envRead.some((k) => /^(AUTH_|NEXTAUTH_|SECRET_KEY$|JWT_SECRET$|SESSION_SECRET$)/.test(k));
    if (!reads) return [];
    const wanted = ctx.envRead.filter((k) => /^(AUTH|NEXTAUTH)_(GITHUB|GOOGLE)_(ID|SECRET)$/.test(k));
    const plan: ProvisionPlan = {
      id: "auth:secret",
      provider: "auth",
      action: "secret",
      title: `Generate ${key} for sign-in sessions`,
      what: `Make a random 32-byte ${key} on this machine, used to sign session cookies. It never leaves your machine except to your host's env.`,
      creates: [`${key} (random, 32 bytes)`],
      env: [key],
      envTargets: ["local", "host"],
      cost: "Free.",
      undo: `Rotating ${key} signs everyone out; generate a new one the same way.`,
      manual: wanted.map((k) => ({
        key: k,
        how: /GITHUB/.test(k) ? "Create an OAuth app; callback URL /api/auth/callback/github" : "Create an OAuth client ID (Web application); redirect URI /api/auth/callback/google",
        url: /GITHUB/.test(k) ? "https://github.com/settings/applications/new" : "https://console.cloud.google.com/apis/credentials",
      })),
      input: { key },
    };
    return [plan];
  },
  async run(plan) {
    const key = String(plan.input.key);
    return { plan, ok: true, summary: `Generated ${key}.`, resources: [], env: { [key]: randomBytes(32).toString("base64url") } };
  },
};
