import { randomUUID } from "node:crypto";
import { evaluate, git, type Approver, type StepCard } from "@workbench/core";
import type { Infra } from "./infra.ts";
import { InfraState } from "./project.ts";
import { pushWithToken } from "./providers/github.ts";
import { HOSTS, type DeployStatus } from "./providers/index.ts";
import { shipCheck, type ShipReport } from "./ship.ts";

export type DeployEvent =
  | { type: "ship"; report: ShipReport }
  | { type: "card"; card: StepCard }
  | { type: "pushing"; branch: string }
  | { type: "state"; status: DeployStatus }
  | { type: "done"; result: DeployResult };

export interface DeployResult {
  ok: boolean;
  url?: string;
  state?: DeployStatus["state"];
  message: string;
}

export interface DeployOptions {
  approver: Approver;
  /** A Ship check already run for this HEAD; otherwise one runs first. */
  report?: ShipReport;
  pollMs?: number;
  timeoutMs?: number;
  onEvent?: (e: DeployEvent) => void;
}

const MARK = { pass: "✓", warn: "!", fail: "✗", skip: "–" } as const;

/**
 * One click from a checked HEAD to a live URL: Ship check, a Deploy card that
 * shows what the check found, push, build on the host, wait until it is live.
 */
export async function deploy(infra: Infra, opts: DeployOptions): Promise<DeployResult> {
  const finish = (r: DeployResult) => (opts.onEvent?.({ type: "done", result: r }), r);
  const ctx = await infra.context();
  const host = HOSTS[ctx.host];
  const rc = await infra.runContext(ctx, host.id);
  if (!rc.token) return finish({ ok: false, message: `Connect ${host.name} first (Ship screen, or \`wb connect ${host.id}\`).` });
  if (!ctx.github || !host.linked(ctx.resources)) return finish({ ok: false, message: `Create the GitHub repo and the ${host.name} ${host.id === "vercel" ? "project" : "service"} first (under Next steps on the Ship screen, or \`wb provision\`).` });

  const report = opts.report ?? (await shipCheck(infra));
  opts.onEvent?.({ type: "ship", report });
  const head = (await git(ctx.root, ["rev-parse", "--short", "HEAD"])).trim();
  const fails = report.items.filter((i) => i.status === "fail");
  const decision = evaluate({ tool: "Deploy", input: {} }, { root: ctx.root });
  const card: StepCard = {
    id: randomUUID().slice(0, 8),
    title: `Deploy ${ctx.branch} (${head}) to production`,
    what: fails.length ? `Ship check found ${fails.length} problem${fails.length === 1 ? "" : "s"}. Deploying anyway is your call.` : `Ship check passed. ${host.name} builds this commit from GitHub and puts it live.`,
    tool: "Deploy",
    risk: decision.risk,
    reason: decision.reason,
    files: [],
    preview: report.items.map((i) => `${MARK[i.status]} ${i.title}: ${i.detail}`).join("\n"),
    status: "pending",
    createdAt: new Date().toISOString(),
  };
  opts.onEvent?.({ type: "card", card });
  const answer = await opts.approver.review(card);
  if (answer.kind !== "accept") return finish({ ok: false, message: "Not deployed." });

  // The host builds what is on GitHub, so push first.
  let ahead = 1;
  try {
    ahead = Number((await git(ctx.root, ["rev-list", "--count", "@{u}..HEAD"])).trim());
  } catch {
    ahead = 1;
  }
  if (ahead > 0) {
    opts.onEvent?.({ type: "pushing", branch: ctx.branch });
    const gh = await infra.token("github");
    try {
      if (gh) await pushWithToken(ctx.root, ctx.branch, gh);
      else await git(ctx.root, ["push", "-u", "origin", ctx.branch]);
    } catch (e) {
      return finish({ ok: false, message: `Push failed: ${(e as Error).message.replaceAll(gh || "\0", "[token]")}` });
    }
  }

  let status = await host.createDeployment(rc, ctx.branch);
  opts.onEvent?.({ type: "state", status });
  const until = Date.now() + (opts.timeoutMs ?? 15 * 60_000);
  while (!["READY", "ERROR", "CANCELED"].includes(status.state)) {
    if (Date.now() > until) return finish({ ok: false, url: status.url, state: status.state, message: `Still ${status.state.toLowerCase()} after 15 minutes; check it on ${host.name}.` });
    await new Promise((r) => setTimeout(r, opts.pollMs ?? 3000));
    const next = await host.deploymentStatus(rc, status.id);
    if (next.state !== status.state) opts.onEvent?.({ type: "state", status: next });
    status = next;
  }
  if (status.state !== "READY") return finish({ ok: false, url: status.url, state: status.state, message: `The build ${status.state === "ERROR" ? "failed" : "was canceled"} on ${host.name}. Its log explains why.` });
  new InfraState(ctx.root).add({ provider: host.id, kind: "deployment", id: status.id, name: head, url: status.url });
  return finish({ ok: true, url: status.url, state: status.state, message: `Live at ${status.url}` });
}
