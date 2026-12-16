import { ClaudeSdkAdapter, type ClaudeSdkOptions } from "./claude-sdk.ts";
import { CLI_PRESETS, CliAgentAdapter, customPreset, type CliAdapterOptions } from "./cli.ts";
import type { AgentAdapter } from "./types.ts";

export interface RegistryOptions extends CliAdapterOptions {
  claude?: ClaudeSdkOptions;
  /** Developer-defined agents: id -> command template with {task}. */
  custom?: Record<string, string>;
}

/** Every agent Workbench knows how to drive. */
export function agentRegistry(opts: RegistryOptions = {}): AgentAdapter[] {
  return [
    new ClaudeSdkAdapter(opts.claude),
    ...CLI_PRESETS.map((p) => new CliAgentAdapter(p, opts)),
    ...Object.entries(opts.custom ?? {}).map(([id, cmd]) => new CliAgentAdapter(customPreset(id, cmd), opts)),
  ];
}

export function findAgent(agents: AgentAdapter[], id: string): AgentAdapter | undefined {
  return agents.find((a) => a.id === id);
}
