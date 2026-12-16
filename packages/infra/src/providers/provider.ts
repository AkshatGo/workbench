import type { ProjectContext } from "../project.ts";
import type { Account, Fetch, Meter, ProviderInfo, ProvisionPlan, ProvisionResult } from "../types.ts";

export interface RunContext {
  ctx: ProjectContext;
  /** The provider's token; empty for providers that need none. */
  token: string;
  fetch?: Fetch;
  /** Values already in .env.local, for steps that push env to the host. */
  localEnv: Record<string, string>;
}

export interface Provider {
  info: ProviderInfo;
  /** Check a token and say whose it is. */
  verify(token: string, fetch?: Fetch): Promise<Account>;
  /** Steps this provider would take for this project now. Empty when nothing is needed. */
  plans(ctx: ProjectContext): ProvisionPlan[];
  run(plan: ProvisionPlan, rc: RunContext): Promise<ProvisionResult>;
  meter?(rc: RunContext): Promise<Meter[]>;
}
