/**
 * Infra: Workbench connects the accounts a developer already has (GitHub,
 * Neon, Vercel, Render, an auth library) instead of hosting anything itself. Every
 * action that creates or changes something in the cloud is a Provision step:
 * shown as a card first, run only after the developer accepts it.
 */

export type ProviderId = "github" | "neon" | "auth" | "vercel" | "render";
/** Where the app runs. */
export type HostId = "vercel" | "render";
export type ProviderKind = "repo" | "database" | "auth" | "hosting";

/** A fetch the providers call; tests pass a fake. */
export type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

export interface ProviderInfo {
  id: ProviderId;
  name: string;
  kind: ProviderKind;
  /** Where to make a token, and the least access it needs. Absent when no token is needed. */
  token?: { url: string; scopes: string };
  /** What the free tier gives, in plain words. */
  freeTier: string;
}

export interface Account {
  /** The account the token belongs to, e.g. a GitHub login or a Neon email. */
  name: string;
}

/** One cloud action, described before it runs. */
export interface ProvisionPlan {
  /** Stable for the same action, so a card can be matched to its plan. */
  id: string;
  provider: ProviderId;
  action: string;
  title: string;
  /** What will happen, in one line. */
  what: string;
  /** Things that will exist afterwards, e.g. "Neon project next-rag (aws-us-east-2)". */
  creates: string[];
  /** Env var names this step sets. Values are never shown on a card. */
  env: string[];
  /** Where the values go. */
  envTargets: ("local" | "host")[];
  /** What it costs: always the free tier unless the developer chose otherwise. */
  cost: string;
  /** How to undo it. */
  undo: string;
  /** Extra facts the card should show, e.g. build and start commands. */
  details?: { label: string; value: string }[];
  /** Values only the developer can get (e.g. OAuth app keys), with where to get them. */
  manual?: { key: string; how: string; url: string }[];
  input: Record<string, unknown>;
}

export interface ProvisionResult {
  plan: ProvisionPlan;
  ok: boolean;
  summary: string;
  /** Resources made, for the infra panel. Never holds secrets. */
  resources: Resource[];
  /** Values to wire into env. Secrets live here only on their way to .env.local, the keychain or the host. */
  env: Record<string, string>;
}

export interface Resource {
  provider: ProviderId;
  kind: string;
  id: string;
  name: string;
  url?: string;
}

/** Usage against the free tier, for the meter. */
export interface Meter {
  provider: ProviderId;
  label: string;
  used: number;
  limit: number;
  unit: string;
  /** Free tier resets: "monthly", "daily" or "never" (a cap). */
  period: "monthly" | "daily" | "never";
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly provider: ProviderId,
    readonly status?: number,
  ) {
    super(message);
  }
}
