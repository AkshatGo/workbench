/**
 * The contract between the Electron main process and the UI. Everything that
 * crosses it is plain JSON. The UI never gets Node, the filesystem or keys;
 * it asks the main process through these calls.
 */
import type { BuildMap } from "@workbench/map";
import type { CardAnswer, Mode, StepCard } from "@workbench/core";

export type { BuildMap, CardAnswer, Mode, StepCard };
export type { MapBox } from "@workbench/map";

export interface ProjectInfo {
  root: string;
  name: string;
  branch: string;
  clean: boolean;
}

export interface AgentStatus {
  id: string;
  name: string;
  control: "tool" | "diff" | "tool+diff";
  available: boolean;
  version?: string;
  detail?: string;
}

export interface TimelineItem {
  sha: string;
  title: string;
  date: string;
  stepId: string;
}

export interface Settings {
  theme: "paper" | "ink" | "system";
  density: "compact" | "comfortable";
  agent: string;
  mode: Mode;
  budgetUsd: number;
  recent: string[];
}

export interface StartSession {
  task: string;
  agent: string;
  mode: Mode;
  budgetUsd: number;
}

/** Events pushed from the main process to the UI. */
export type UiEvent =
  | { type: "started"; sessionId: string; agent: string; mode: Mode; task: string }
  | { type: "card"; card: StepCard }
  | { type: "decided"; card: StepCard }
  | { type: "text"; text: string }
  | { type: "output"; stream: "stdout" | "stderr"; text: string }
  | { type: "cost"; usd: number }
  | { type: "checkpoint"; sha: string; files: string[] }
  | { type: "done"; ok: boolean; summary: string; costUsd?: number }
  | { type: "error"; message: string };

export interface FileView {
  path: string;
  text: string;
  truncated: boolean;
}

export interface WorkbenchApi {
  pickProject(): Promise<ProjectInfo | null>;
  openProject(root: string): Promise<ProjectInfo>;
  project(): Promise<ProjectInfo | null>;
  map(): Promise<BuildMap>;
  readFile(rel: string): Promise<FileView>;
  agents(): Promise<AgentStatus[]>;
  startSession(s: StartSession): Promise<{ sessionId: string }>;
  stopSession(): Promise<void>;
  answerCard(cardId: string, answer: CardAnswer): Promise<boolean>;
  answerQuestion(cardId: string, text: string): Promise<void>;
  timeline(): Promise<TimelineItem[]>;
  undo(sha: string): Promise<TimelineItem[]>;
  owners(): Promise<string[]>;
  setOwner(rel: string, mine: boolean): Promise<string[]>;
  keyStatus(): Promise<{ set: boolean; hint?: string; backend: string }>;
  setKey(value: string): Promise<{ set: boolean; hint?: string; backend: string }>;
  clearKey(): Promise<{ set: boolean; backend: string }>;
  settings(): Promise<Settings>;
  saveSettings(patch: Partial<Settings>): Promise<Settings>;
  onEvent(cb: (e: UiEvent) => void): () => void;
}

export const CHANNELS = [
  "pickProject",
  "openProject",
  "project",
  "map",
  "readFile",
  "agents",
  "startSession",
  "stopSession",
  "answerCard",
  "answerQuestion",
  "timeline",
  "undo",
  "owners",
  "setOwner",
  "keyStatus",
  "setKey",
  "clearKey",
  "settings",
  "saveSettings",
] as const satisfies ReadonlyArray<Exclude<keyof WorkbenchApi, "onEvent">>;

export type Channel = (typeof CHANNELS)[number];
export const EVENT_CHANNEL = "wb:event";

export const DEFAULT_SETTINGS: Settings = {
  theme: "system",
  density: "compact",
  agent: "claude-sdk",
  mode: "pair",
  budgetUsd: 2,
  recent: [],
};
