import { client } from "../http.ts";
import type { ProjectContext } from "../project.ts";
import type { ProvisionPlan, Resource } from "../types.ts";
import type { DeployStatus, Host } from "./host.ts";
import type { Provider, RunContext } from "./provider.ts";

/**
 * Render (api-docs.render.com): long-running web services built from a GitHub
 * repo. Shapes follow Render's public OpenAPI spec (render-oss/cli client).
 */
const API = "https://api.render.com/v1";
/** render.com/docs/free */
export const RENDER_FREE = { instanceHours: 750, spinDownMinutes: 15 };
export const RENDER_REGIONS = ["oregon", "ohio", "virginia", "frankfurt", "singapore"] as const;
const DEFAULT_REGION = "singapore";

const renderService = (resources: Resource[]) => resources.find((r) => r.provider === "render" && r.kind === "service");

interface Owner {
  id: string;
  name: string;
  email?: string;
  type?: string;
}
type Deploy = { id: string; status?: string };

/** How Render builds and starts this project, or why it cannot tell. */
export function commandsFor(ctx: ProjectContext): { runtime: "node" | "python"; build: string; start: string; missing: string[] } | null {
  if (ctx.language === "javascript") {
    const pm = ctx.packageManager;
    const install = pm === "npm" ? "npm ci" : pm === "yarn" ? "yarn install --frozen-lockfile" : pm === "pnpm" ? "pnpm install --frozen-lockfile" : "bun install";
    const run = (s: string) => (pm === "npm" ? `npm run ${s}` : `${pm} run ${s}`);
    const build = ctx.scripts.build ? `${install} && ${run("build")}` : install;
    const start = ctx.scripts.start ? (pm === "npm" ? "npm start" : `${pm} start`) : ctx.app ? `node ${ctx.app.file}` : "";
    return start ? { runtime: "node", build, start, missing: [] } : null;
  }
  const req = ctx.pyRequirements;
  const build = ctx.pyManifest === "pyproject" ? "pip install ." : "pip install -r requirements.txt";
  if (!ctx.app) return null;
  const module = ctx.app.file.replace(/\.py$/, "").replaceAll("/", ".");
  if (ctx.app.kind === "fastapi") {
    return { runtime: "python", build, start: `uvicorn ${module}:${ctx.app.symbol} --host 0.0.0.0 --port $PORT`, missing: /\buvicorn\b/.test(req) ? [] : ["uvicorn"] };
  }
  return { runtime: "python", build, start: `gunicorn ${module}:${ctx.app.symbol}`, missing: /\bgunicorn\b/.test(req) ? [] : ["gunicorn"] };
}

export const render: Provider = {
  info: {
    id: "render",
    name: "Render",
    kind: "hosting",
    token: { url: "https://dashboard.render.com/u/settings#api-keys", scopes: "an API key (Render keys reach every workspace you belong to)" },
    freeTier: `Free web services: ${RENDER_FREE.instanceHours} instance hours a month per workspace; they sleep after ${RENDER_FREE.spinDownMinutes} minutes idle and take about a minute to wake.`,
  },
  async verify(token, fetch) {
    const owners = await client("render", API, token, fetch).get<{ owner: Owner }[]>("/owners?limit=20");
    const first = owners[0]?.owner;
    if (!first) throw new Error("This Render key has no workspace.");
    return { name: first.name || first.email || first.id };
  },
  plans(ctx) {
    if (ctx.host !== "render" || renderService(ctx.resources)) return [];
    if (!ctx.github) return []; // Render builds from GitHub: the GitHub step comes first
    const cmd = commandsFor(ctx);
    const repo = `https://github.com/${ctx.github.owner}/${ctx.github.repo}`;
    if (!cmd) {
      return [
        {
          id: "render:create-service",
          provider: "render",
          action: "create-service",
          title: `Create Render web service ${ctx.name}`,
          what: `Workbench cannot tell how to start this app. Add a "start" script (or a Flask/FastAPI/Express app object), then try again.`,
          creates: [],
          env: [],
          envTargets: [],
          cost: "Free plan.",
          undo: "Nothing is created.",
          input: { blocked: true },
        },
      ];
    }
    const plan: ProvisionPlan = {
      id: "render:create-service",
      provider: "render",
      action: "create-service",
      title: `Create Render web service ${ctx.name}`,
      what: `Create a free ${cmd.runtime === "node" ? "Node" : "Python"} web service in ${DEFAULT_REGION} from ${ctx.github.owner}/${ctx.github.repo} (${ctx.branch}). Pushes to ${ctx.branch} deploy, and the first deploy starts now.`,
      details: [
        { label: "build", value: cmd.build },
        { label: "start", value: cmd.start },
      ],
      creates: [`Render web service ${ctx.name} (${DEFAULT_REGION}, free)`],
      env: [],
      envTargets: [],
      cost: `Free plan: ${RENDER_FREE.instanceHours} instance hours a month; sleeps after ${RENDER_FREE.spinDownMinutes} minutes idle.`,
      undo: "Delete the service in its Render settings.",
      input: { name: ctx.name, region: DEFAULT_REGION, runtime: cmd.runtime, buildCommand: cmd.build, startCommand: cmd.start, repo, branch: ctx.branch, envKeys: ctx.envRead },
    };
    if (cmd.missing.length) {
      plan.manual = cmd.missing.map((m) => ({ key: m, how: `Add ${m} to your requirements: Render starts the app with it.`, url: "https://render.com/docs/deploy-flask" }));
    }
    return [plan];
  },
  async run(plan, rc) {
    const api = client("render", API, rc.token, rc.fetch);
    if (plan.action === "create-service") {
      if (plan.input.blocked) throw new Error("Workbench cannot tell how to start this app yet.");
      const owners = await api.get<{ owner: Owner }[]>("/owners?limit=20");
      const owner = owners[0]?.owner;
      if (!owner) throw new Error("This Render key has no workspace.");
      // Values the code reads and that are set locally go with the service, so the first deploy has them.
      const keys = ((plan.input.envKeys as string[]) ?? []).filter((k) => rc.localEnv[k] !== undefined && !/^(PORT|NODE_ENV)$/.test(k));
      const r = await api.post<{ service: { id: string; name: string; dashboardUrl?: string; serviceDetails?: { url?: string } }; deployId?: string }>("/services", {
        type: "web_service",
        name: plan.input.name,
        ownerId: owner.id,
        repo: plan.input.repo,
        branch: plan.input.branch,
        autoDeployTrigger: "commit",
        envVars: keys.map((k) => ({ key: k, value: rc.localEnv[k]! })),
        serviceDetails: {
          runtime: plan.input.runtime,
          plan: "free",
          region: plan.input.region,
          envSpecificDetails: { buildCommand: plan.input.buildCommand, startCommand: plan.input.startCommand },
        },
      });
      const url = r.service.serviceDetails?.url;
      const resources: Resource[] = [{ provider: "render", kind: "service", id: r.service.id, name: r.service.name, ...(url ? { url } : r.service.dashboardUrl ? { url: r.service.dashboardUrl } : {}) }];
      return { plan, ok: true, summary: `Created Render service ${r.service.name}${url ? ` at ${url}` : ""}${keys.length ? ` with ${keys.length} env var${keys.length === 1 ? "" : "s"}` : ""}. Its first deploy is building.`, resources, env: {} };
    }
    if (plan.action === "sync-env") {
      const keys = (plan.input.keys as string[]).filter((k) => rc.localEnv[k] !== undefined);
      await renderHost.pushEnv(rc, keys.map((k) => ({ key: k, value: rc.localEnv[k]! })));
      return { plan, ok: true, summary: `Set ${keys.length} env var${keys.length === 1 ? "" : "s"} on Render: ${keys.join(", ")}.`, resources: [], env: {} };
    }
    throw new Error(`Unknown Render action ${plan.action}.`);
  },
};

const STATE: Record<string, DeployStatus["state"]> = {
  created: "QUEUED",
  queued: "QUEUED",
  build_in_progress: "BUILDING",
  update_in_progress: "BUILDING",
  pre_deploy_in_progress: "BUILDING",
  live: "READY",
  build_failed: "ERROR",
  update_failed: "ERROR",
  pre_deploy_failed: "ERROR",
  canceled: "CANCELED",
  deactivated: "CANCELED",
};
const toStatus = (d: Deploy, url: string): DeployStatus => ({ id: d.id, url, state: STATE[d.status ?? "queued"] ?? "BUILDING" });

function linkedOrThrow(rc: RunContext): Resource {
  const s = renderService(rc.ctx.resources);
  if (!s) throw new Error("Create the Render service first.");
  return s;
}

export const renderHost: Host = {
  id: "render",
  name: "Render",
  linked: renderService,
  async envKeys(rc) {
    const s = renderService(rc.ctx.resources);
    if (!s || !rc.token) return null;
    const r = await client("render", API, rc.token, rc.fetch).get<{ envVar: { key: string } }[]>(`/services/${encodeURIComponent(s.id)}/env-vars?limit=100`);
    return r.map((e) => e.envVar.key);
  },
  async pushEnv(rc, vars) {
    // One key at a time: PUT on the whole list would delete keys set by hand on Render.
    const s = linkedOrThrow(rc);
    const api = client("render", API, rc.token, rc.fetch);
    for (const v of vars) await api.put(`/services/${encodeURIComponent(s.id)}/env-vars/${encodeURIComponent(v.key)}`, { value: v.value });
  },
  async createDeployment(rc) {
    // Render deploys the latest commit of the linked branch.
    const s = linkedOrThrow(rc);
    const d = await client("render", API, rc.token, rc.fetch).post<Deploy>(`/services/${encodeURIComponent(s.id)}/deploys`, {});
    return toStatus(d, s.url ?? "");
  },
  async deploymentStatus(rc, id) {
    const s = linkedOrThrow(rc);
    const d = await client("render", API, rc.token, rc.fetch).get<Deploy>(`/services/${encodeURIComponent(s.id)}/deploys/${encodeURIComponent(id)}`);
    return toStatus(d, s.url ?? "");
  },
  envSettings: "the Render service's Environment settings",
};
