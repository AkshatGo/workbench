import type { ProjectContext } from "../project.ts";
import type { HostId, Resource } from "../types.ts";
import type { RunContext } from "./provider.ts";

/** One deploy, in words common to every host. */
export interface DeployStatus {
  id: string;
  url: string;
  state: "QUEUED" | "INITIALIZING" | "BUILDING" | "READY" | "ERROR" | "CANCELED";
}

/** What Deploy, env sync and the env table need from wherever the app runs. */
export interface Host {
  id: HostId;
  name: string;
  /** The project or service Workbench linked for this repo, if any. */
  linked(resources: Resource[]): Resource | undefined;
  /** Env var names already set there; null when nothing is linked. */
  envKeys(rc: RunContext): Promise<string[] | null>;
  pushEnv(rc: RunContext, vars: { key: string; value: string }[]): Promise<void>;
  createDeployment(rc: RunContext, ref: string): Promise<DeployStatus>;
  deploymentStatus(rc: RunContext, id: string): Promise<DeployStatus>;
  /** Where to remove env vars by hand, for the undo line. */
  envSettings: string;
}

/**
 * Which host this project deploys to: the one already linked, else the developer's
 * choice, else the one that suits the framework (Next.js on Vercel; long-running
 * Express, Flask and FastAPI servers on Render).
 */
export function chooseHost(ctx: Pick<ProjectContext, "framework" | "resources" | "hostChoice">): HostId {
  if (ctx.resources.some((r) => r.provider === "render" && r.kind === "service")) return "render";
  if (ctx.resources.some((r) => r.provider === "vercel" && r.kind === "project")) return "vercel";
  if (ctx.hostChoice) return ctx.hostChoice;
  return ctx.framework === "nextjs" || ctx.framework === "fastapi" ? "vercel" : "render";
}
