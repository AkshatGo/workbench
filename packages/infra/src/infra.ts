import { randomUUID } from "node:crypto";
import { checkpoint, evaluate, redact, SecretVault, type Approver, type KeyStore, type StepCard } from "@workbench/core";
import { addToExample, ensureIgnored, localEnvFile, readLocalEnv, writeLocalEnv } from "./env.ts";
import { InfraState, projectContext, type ProjectContext } from "./project.ts";
import { HOSTS, PROVIDERS, providerById, type Host, type Provider, type RunContext } from "./providers/index.ts";
import { RENDER_REGIONS } from "./providers/render.ts";
import type { Account, Fetch, HostId, Meter, ProviderId, ProviderInfo, ProvisionPlan, ProvisionResult, Resource } from "./types.ts";

export interface InfraOptions {
  root: string;
  keys: KeyStore;
  approver: Approver;
  fetch?: Fetch;
  /** Values that must be redacted from anything shown (filled with every value Workbench handles). */
  vault?: SecretVault;
  onEvent?: (e: InfraEvent) => void;
}

export type InfraEvent = { type: "card"; card: StepCard } | { type: "result"; result: Omit<ProvisionResult, "env"> & { envKeys: string[] } } | { type: "error"; plan: ProvisionPlan; message: string };

export interface ProviderStatus {
  info: ProviderInfo;
  connected: boolean;
  account?: string;
}

export interface EnvStatus {
  key: string;
  local: boolean;
  /** null when there is no host to ask. */
  host: boolean | null;
}

export interface InfraStatus {
  providers: ProviderStatus[];
  resources: Resource[];
  env: EnvStatus[];
  envFile: string;
  plans: ProvisionPlan[];
  /** Where the app runs, and whether the developer chose it (else Workbench picked by framework). */
  host: HostId;
  hostChosen: boolean;
}

const tokenKey = (id: ProviderId) => `token:${id}`;

export class Infra {
  readonly vault: SecretVault;
  constructor(readonly opts: InfraOptions) {
    this.vault = opts.vault ?? new SecretVault();
  }

  async token(id: ProviderId): Promise<string> {
    const p = providerById(id)!;
    if (!p.info.token) return "";
    const t = await this.opts.keys.get(tokenKey(id));
    if (t) this.vault.add(t);
    return t ?? "";
  }

  /** Check a token with the provider, then keep it in the OS keychain. */
  async connect(id: ProviderId, token: string): Promise<Account> {
    const p = providerById(id);
    if (!p?.info.token) throw new Error(`${id} needs no token.`);
    const t = token.trim();
    if (!t || /\s/.test(t) || t.length > 512) throw new Error("That does not look like a token.");
    this.vault.add(t);
    const account = await p.verify(t, this.opts.fetch);
    await this.opts.keys.set(tokenKey(id), t);
    await this.opts.keys.set(`account:${id}`, account.name);
    return account;
  }

  async disconnect(id: ProviderId): Promise<void> {
    await this.opts.keys.delete(tokenKey(id));
    await this.opts.keys.delete(`account:${id}`);
  }

  async context(): Promise<ProjectContext> {
    return projectContext(this.opts.root);
  }

  async runContext(ctx: ProjectContext, id: ProviderId): Promise<RunContext> {
    const localEnv = readLocalEnv(ctx.root, localEnvFile(ctx));
    for (const v of Object.values(localEnv)) this.vault.add(v);
    return { ctx, token: await this.token(id), fetch: this.opts.fetch, localEnv };
  }

  async status(): Promise<InfraStatus> {
    const ctx = await this.context();
    const providers: ProviderStatus[] = [];
    for (const p of PROVIDERS) {
      const connected = !p.info.token || !!(await this.opts.keys.get(tokenKey(p.info.id)));
      providers.push({ info: p.info, connected, account: (await this.opts.keys.get(`account:${p.info.id}`)) ?? undefined });
    }
    const file = localEnvFile(ctx);
    const local = readLocalEnv(ctx.root, file);
    let host: string[] | null = null;
    try {
      host = await HOSTS[ctx.host].envKeys(await this.runContext(ctx, ctx.host));
    } catch {
      host = null;
    }
    const env = ctx.envRead.filter((k) => !/^(NODE_ENV|VERCEL.*|PORT)$/.test(k)).map((key) => ({ key, local: key in local, host: host ? host.includes(key) : null }));
    return { providers, resources: ctx.resources, env, envFile: file, plans: await this.plans(ctx), host: ctx.host, hostChosen: !!ctx.hostChoice };
  }

  /** Every step that would move this project forward now, in order. */
  async plans(ctxIn?: ProjectContext): Promise<ProvisionPlan[]> {
    const ctx = ctxIn ?? (await this.context());
    const local = readLocalEnv(ctx.root, localEnvFile(ctx));
    const out: ProvisionPlan[] = [];
    for (const p of PROVIDERS) {
      for (const plan of p.plans(ctx)) {
        // A step that only sets values already set locally is done.
        if (plan.creates.length && p.info.kind === "auth" && plan.env.every((k) => k in local)) continue;
        out.push(plan);
      }
    }
    // Values set here but missing on the host.
    try {
      const h: Host = HOSTS[ctx.host];
      const rc = await this.runContext(ctx, h.id);
      const host = await h.envKeys(rc);
      if (host) {
        const missing = ctx.envRead.filter((k) => k in local && !host.includes(k) && !/^(PORT|NODE_ENV)$/.test(k));
        if (missing.length)
          out.push({
            id: `${h.id}:sync-env`,
            provider: h.id,
            action: "sync-env",
            title: `Set ${missing.length} env var${missing.length === 1 ? "" : "s"} on ${h.name}`,
            what: `Copy ${missing.join(", ")} from your ${localEnvFile(ctx)} to ${h.id === "vercel" ? "the Vercel project (production and preview), encrypted" : "the Render service"}.`,
            creates: [],
            env: missing,
            envTargets: ["host"],
            cost: "Free.",
            undo: `Remove them in ${h.envSettings}.`,
            input: { keys: missing },
          });
      }
    } catch {
      /* no host yet, or offline: nothing to sync */
    }
    return out;
  }

  /** Show each step as a card; run only the accepted ones. */
  async provision(only?: string[]): Promise<ProvisionResult[]> {
    const results: ProvisionResult[] = [];
    for (;;) {
      // Plans change as steps land (a repo makes a Vercel project possible), so recompute each time.
      const ctx = await this.context();
      const plans = (await this.plans(ctx)).filter((p) => (!only || only.includes(p.id)) && !results.some((r) => r.plan.id === p.id));
      const plan = plans[0];
      if (!plan) return results;
      const result = await this.step(ctx, plan);
      results.push(result);
    }
  }

  private async step(ctx: ProjectContext, planIn: ProvisionPlan): Promise<ProvisionResult> {
    const provider = providerById(planIn.provider)!;
    const decision = evaluate({ tool: "Provision", input: { provider: planIn.provider, action: planIn.action } }, { root: ctx.root });
    const card = cardFor(planIn, decision.risk, decision.reason, localEnvFile(ctx));
    this.opts.onEvent?.({ type: "card", card });
    const answer = decision.kind === "deny" ? { kind: "reject" as const } : await this.opts.approver.review(card);
    const skipped = (summary: string): ProvisionResult => ({ plan: planIn, ok: false, summary, resources: [], env: {} });
    if (answer.kind === "reject") return this.emit(skipped("You skipped this step."));
    if (answer.kind === "self") return this.emit(skipped("You will do this step yourself."));
    const plan = answer.kind === "edit" ? withEdits(planIn, answer.input) : planIn;

    if (provider.info.token && !(await this.token(plan.provider))) return this.emit(skipped(`Connect ${provider.info.name} first.`));
    let result: ProvisionResult;
    try {
      result = await provider.run(plan, await this.runContext(ctx, plan.provider));
    } catch (e) {
      const message = redact((e as Error).message, this.vault);
      this.opts.onEvent?.({ type: "error", plan, message });
      return { plan, ok: false, summary: message, resources: [], env: {} };
    }
    await this.land(ctx, result);
    return this.emit(result);
  }

  /** Record resources, wire env, and commit the tracked part as one undoable step. */
  private async land(ctx: ProjectContext, result: ProvisionResult): Promise<void> {
    const state = new InfraState(ctx.root);
    for (const r of result.resources) state.add(r);
    const keys = Object.keys(result.env);
    if (keys.length === 0) return;
    for (const v of Object.values(result.env)) this.vault.add(v);
    const file = localEnvFile(ctx);
    if (result.plan.envTargets.includes("local")) writeLocalEnv(ctx.root, file, result.env);
    const changed = [(await ensureIgnored(ctx.root, file)) ? ".gitignore" : "", addToExample(ctx.root, keys) ? ".env.example" : ""].filter(Boolean);
    if (changed.length) await checkpoint(ctx.root, { stepId: `infra-${randomUUID().slice(0, 8)}`, title: `Infra: ${result.plan.title}`, files: changed, body: `Env keys: ${keys.join(", ")} (values in ${file}, not committed).` });
    // Values meant for the host too go there as soon as a host exists.
    if (result.plan.envTargets.includes("host")) {
      const fresh = await this.context();
      const h = HOSTS[fresh.host];
      const rc = await this.runContext(fresh, h.id);
      if (rc.token && h.linked(fresh.resources)) {
        await h.pushEnv(rc, keys.map((k) => ({ key: k, value: result.env[k]! }))).catch(() => undefined);
      }
    }
  }

  private emit(result: ProvisionResult): ProvisionResult {
    const { env, ...rest } = result;
    this.opts.onEvent?.({ type: "result", result: { ...rest, summary: redact(rest.summary, this.vault), envKeys: Object.keys(env) } });
    return result;
  }

  /** Where the app should run. Only before a host is linked: moving a live app is a manual job. */
  async setHost(host: HostId): Promise<HostId> {
    const ctx = await this.context();
    const linked = Object.values(HOSTS).find((h) => h.linked(ctx.resources));
    if (linked && linked.id !== host) throw new Error(`This project already deploys to ${linked.name}. Delete that link first if you really want to move it.`);
    new InfraState(ctx.root).setHost(host);
    return host;
  }

  /** Usage against each free tier. Providers that cannot be reached are left out. */
  async meter(): Promise<Meter[]> {
    const ctx = await this.context();
    const out: Meter[] = [];
    for (const p of PROVIDERS as Provider[]) {
      if (!p.meter) continue;
      try {
        const rc = await this.runContext(ctx, p.info.id);
        if (p.info.token && !rc.token) continue;
        out.push(...(await p.meter(rc)));
      } catch {
        /* offline or token revoked: the panel shows the provider as not reachable */
      }
    }
    return out;
  }
}

/** A Provision card: what happens, what it creates, which env keys (never values), cost and undo. */
export function cardFor(plan: ProvisionPlan, risk: StepCard["risk"], reason: string, envFile: string): StepCard {
  const lines = [
    ...plan.creates.map((c) => `+ creates  ${c}`),
    ...(plan.env.length ? [`+ env      ${plan.env.join(", ")}  →  ${plan.envTargets.map((t) => (t === "local" ? envFile : "host")).join(" and ")}`] : []),
    ...(plan.details ?? []).map((d) => `  ${d.label.padEnd(8)} ${d.value}`),
    `  cost     ${plan.cost}`,
    `  undo     ${plan.undo}`,
    ...(plan.manual ?? []).map((m) => `  you      ${m.key}: ${m.how} (${m.url})`),
  ];
  return {
    id: randomUUID().slice(0, 8),
    title: plan.title,
    what: plan.what,
    tool: "Provision",
    risk,
    reason,
    files: plan.env.length && plan.envTargets.includes("local") ? [envFile, ".env.example"] : [],
    preview: lines.join("\n"),
    status: "pending",
    createdAt: new Date().toISOString(),
  };
}

/** The developer may change a name or a region before accepting; nothing else. */
function withEdits(plan: ProvisionPlan, input: Record<string, unknown>): ProvisionPlan {
  const next = { ...plan, input: { ...plan.input } };
  if (typeof input.name === "string" && /^[a-z0-9][a-z0-9-]{0,59}$/.test(input.name)) next.input.name = input.name;
  if (typeof input.region_id === "string" && /^(aws|azure)-[a-z0-9-]+$/.test(input.region_id)) next.input.region_id = input.region_id;
  if (typeof input.region === "string" && (RENDER_REGIONS as readonly string[]).includes(input.region)) next.input.region = input.region;
  return next;
}
