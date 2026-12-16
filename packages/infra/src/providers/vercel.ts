import { client, type Client } from "../http.ts";
import type { DeployStatus, Host } from "./host.ts";
import type { Provider, RunContext } from "./provider.ts";
import type { ProvisionPlan, Resource } from "../types.ts";

const API = "https://api.vercel.com";
/** Hobby plan (vercel.com/docs/plans/hobby). */
export const VERCEL_HOBBY = { deploymentsPerDay: 100 };

const vercelProject = (resources: Resource[]) => resources.find((r) => r.provider === "vercel" && r.kind === "project");

export const vercel: Provider = {
  info: {
    id: "vercel",
    name: "Vercel",
    kind: "hosting",
    token: { url: "https://vercel.com/account/settings/tokens", scopes: "a token scoped to your personal account (or one team)" },
    freeTier: "Hobby: 100 deployments a day, 100 GB transfer and 1M function invocations a month.",
  },
  async verify(token, fetch) {
    const r = await client("vercel", API, token, fetch).get<{ user: { username: string } }>("/v2/user");
    return { name: r.user.username };
  },
  plans(ctx) {
    const out: ProvisionPlan[] = [];
    const project = vercelProject(ctx.resources);
    if (ctx.host !== "vercel") return out;
    if (!project) {
      if (!ctx.github) return []; // a Vercel project deploys from GitHub: the GitHub step comes first
      out.push({
        id: "vercel:create-project",
        provider: "vercel",
        action: "create-project",
        title: `Create Vercel project ${ctx.name}`,
        what: `Create a Vercel project linked to ${ctx.github.owner}/${ctx.github.repo}${ctx.framework === "nextjs" || ctx.framework === "fastapi" ? ` with the ${ctx.framework} preset` : ""}. Pushes to ${ctx.branch} will deploy.`,
        creates: [`Vercel project ${ctx.name}`],
        env: [],
        envTargets: [],
        cost: "Hobby plan (free). Note: Hobby is for non-commercial use.",
        undo: "Delete the project in its Vercel settings.",
        input: { name: ctx.name, framework: ctx.framework === "nextjs" || ctx.framework === "fastapi" ? ctx.framework : null, repo: `${ctx.github.owner}/${ctx.github.repo}` },
      });
    }
    return out;
  },
  async run(plan, rc) {
    const api = client("vercel", API, rc.token, rc.fetch);
    if (plan.action === "create-project") {
      const p = await api.post<{ id: string; name: string }>("/v11/projects", {
        name: plan.input.name,
        ...(plan.input.framework ? { framework: plan.input.framework } : {}),
        gitRepository: { type: "github", repo: plan.input.repo },
      });
      return { plan, ok: true, summary: `Created Vercel project ${p.name}, linked to ${plan.input.repo}.`, resources: [{ provider: "vercel", kind: "project", id: p.id, name: p.name, url: `https://vercel.com/dashboard` }], env: {} };
    }
    if (plan.action === "sync-env") {
      const project = vercelProject(rc.ctx.resources);
      if (!project) throw new Error("Create the Vercel project first.");
      const keys = (plan.input.keys as string[]).filter((k) => rc.localEnv[k] !== undefined);
      await pushEnv(api, project.id, keys.map((k) => ({ key: k, value: rc.localEnv[k]! })));
      return { plan, ok: true, summary: `Set ${keys.length} env var${keys.length === 1 ? "" : "s"} on Vercel: ${keys.join(", ")}.`, resources: [], env: {} };
    }
    throw new Error(`Unknown Vercel action ${plan.action}.`);
  },
  async meter(rc) {
    const project = vercelProject(rc.ctx.resources);
    if (!project) return [];
    const since = Date.now() - 24 * 3600 * 1000;
    const r = await client("vercel", API, rc.token, rc.fetch).get<{ deployments: unknown[] }>(`/v7/deployments?projectId=${encodeURIComponent(project.id)}&since=${since}&limit=100`);
    return [{ provider: "vercel", label: "Vercel deployments today", used: r.deployments.length, limit: VERCEL_HOBBY.deploymentsPerDay, unit: "deploys", period: "daily" }];
  },
};

/** Encrypted env vars for production and preview. Values go straight from .env.local to Vercel. */
export async function pushEnv(api: Client, projectId: string, vars: { key: string; value: string }[]): Promise<void> {
  if (vars.length === 0) return;
  await api.post(`/v10/projects/${encodeURIComponent(projectId)}/env?upsert=true`, vars.map((v) => ({ key: v.key, value: v.value, type: "encrypted", target: ["production", "preview"] })));
}

/** Env var names already set on the Vercel project. */
export async function hostEnvKeys(rc: RunContext): Promise<string[] | null> {
  const project = vercelProject(rc.ctx.resources);
  if (!project || !rc.token) return null;
  type Env = { key: string; target?: string[] | string };
  const r = await client("vercel", API, rc.token, rc.fetch).get<Env[] | { envs: Env[] }>(`/v10/projects/${encodeURIComponent(project.id)}/env`);
  const envs = Array.isArray(r) ? r : r.envs;
  return [...new Set(envs.filter((e) => [e.target ?? []].flat().includes("production")).map((e) => e.key))];
}

export async function createDeployment(rc: RunContext, ref: string): Promise<DeployStatus> {
  const project = vercelProject(rc.ctx.resources);
  if (!project || !rc.ctx.github) throw new Error("Link a GitHub repo and a Vercel project first.");
  const d = await client("vercel", API, rc.token, rc.fetch).post<{ id: string; url: string; readyState: DeployStatus["state"] }>("/v13/deployments", {
    name: project.name,
    project: project.id,
    target: "production",
    gitSource: { type: "github", org: rc.ctx.github.owner, repo: rc.ctx.github.repo, ref },
  });
  return { id: d.id, url: `https://${d.url}`, state: d.readyState };
}

export async function deploymentStatus(rc: RunContext, id: string): Promise<DeployStatus> {
  const d = await client("vercel", API, rc.token, rc.fetch).get<{ id: string; url: string; readyState: DeployStatus["state"] }>(`/v13/deployments/${encodeURIComponent(id)}`);
  return { id: d.id, url: `https://${d.url}`, state: d.readyState };
}

export const vercelHost: Host = {
  id: "vercel",
  name: "Vercel",
  linked: vercelProject,
  envKeys: hostEnvKeys,
  async pushEnv(rc, vars) {
    const project = vercelProject(rc.ctx.resources);
    if (!project) throw new Error("Create the Vercel project first.");
    await pushEnv(client("vercel", API, rc.token, rc.fetch), project.id, vars);
  },
  createDeployment,
  deploymentStatus,
  envSettings: "the Vercel project's Environment Variables settings",
};
