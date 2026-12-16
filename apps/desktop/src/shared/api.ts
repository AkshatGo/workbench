/**
 * The contract between the Electron main process and the UI. Everything that
 * crosses it is plain JSON. The UI never gets Node, the filesystem or keys;
 * it asks the main process through these calls.
 */
import type { BuildMap } from "@workbench/map";
import type { CardAnswer, DoctorFix, DoctorItem, DoctorReport, Mode, StepCard } from "@workbench/core";
import type { CheckResult, Finding, FixReport, QuarantineResult, ScanResult } from "@workbench/cleanup";
import type { DeployResult, DesignFinding, InfraStatus, Meter, ProviderId, ShipItem, ShipReport } from "@workbench/infra";
import type { AnswerResult, Brief, Candidate, IdeaRoomState, Profile, Recap, RecapAnswer, RecapQuestion, ScopeCut, SliceStep, SprintSettings, WarmPing } from "@workbench/coach/types";

export type { AnswerResult, Brief, Candidate, IdeaRoomState, Profile, Recap, RecapAnswer, RecapQuestion, ScopeCut, SliceStep, SprintSettings, WarmPing };

export type { DoctorFix, DoctorItem, DoctorReport };
export type { BuildMap, CardAnswer, CheckResult, Finding, Mode, QuarantineResult, ScanResult, StepCard };
export { KIND_LABEL } from "@workbench/cleanup/labels";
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
  /** Pair and Recap questions. Sprint mode turns them off unless the sprint keeps them. */
  questions: boolean;
  /** ask: check, then you choose to download and restart. auto: download in the background, install on quit. off: never check. */
  updates: "ask" | "auto" | "off";
  /** Send scrubbed crash reports. Off until you turn it on. */
  crashReports: boolean;
}

export type UpdateStatus =
  | { state: "idle" }
  | { state: "unavailable"; message: string }
  | { state: "checking" }
  | { state: "current"; checkedAt: string }
  | { state: "available"; version?: string; notes?: string; checkedAt: string }
  | { state: "downloading"; version?: string; percent: number }
  | { state: "ready"; version?: string }
  | { state: "error"; message: string };

/** Your Workbench account. Optional: everything works signed out with your own Anthropic key. */
export type AccountStatus =
  | { state: "unavailable"; message: string }
  | { state: "signed-out"; consentVersion: string; message?: string }
  | { state: "signing-in"; userCode: string; verificationUri: string }
  | {
      state: "signed-in";
      login: string;
      plan: "free" | "pro";
      /** When the paid period ends (Pro). */
      periodEnd: string | null;
      /** False once Pro is cancelled: it stays until periodEnd. */
      renews: boolean;
      /** This month's managed credits left, in US dollars (Pro). */
      creditsUsd: number | null;
      payments: { razorpay: boolean; stripe: boolean };
      /** Shown from the signed licence on this computer; the server could not be reached. */
      offline: boolean;
    };

/** One crash, scrubbed of secrets, paths and code, exactly as it would be sent. */
export interface CrashReport {
  id: string;
  at: string;
  version: string;
  platform: string;
  arch: string;
  where: "main" | "renderer" | "window" | "child";
  message: string;
  stack: string;
  sent: boolean;
}

export interface StartSession {
  task: string;
  agent: string;
  mode: Mode;
  budgetUsd: number;
  /** The brief's first-slice step this session works on: ticked off when it ends well. */
  step?: string;
}

export interface SprintStatus {
  settings: SprintSettings | null;
  /** Minutes to the deadline; negative once it has passed. */
  minutesLeft: number | null;
  timer: string | null;
  cut: ScopeCut | null;
  warm: { url: string; running: boolean; last?: WarmPing } | null;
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
  | { type: "error"; message: string }
  /** Cleanup progress while fixes are checked on their own branch. */
  | { type: "clean"; phase: "applied"; applied: number; skipped: { title: string; reason: string }[] }
  | { type: "clean"; phase: "check-start"; name: string; command: string }
  | { type: "clean"; phase: "check-done"; result: CheckResult }
  | { type: "clean"; phase: "baseline"; name: string }
  | { type: "clean"; phase: "done"; result: QuarantineResult }
  /** Ship check items as they are decided, and the project's checks as they run. */
  | { type: "ship"; item: ShipItem }
  | { type: "ship-check"; name: string; command: string; ok?: boolean }
  /** A provisioning step finished (or was skipped). Never carries values. */
  | { type: "infra"; ok: boolean; summary: string }
  | { type: "deploy"; state: string; url?: string; message?: string }
  /** Keep-warm pinged the live app. */
  | { type: "warm"; url: string; ping: WarmPing }
  | { type: "update"; status: UpdateStatus }
  | { type: "account"; status: AccountStatus };

export type { FixReport, DeployResult, DesignFinding, InfraStatus, Meter, ProviderId, ShipItem, ShipReport };
export { THEMES, type Theme } from "@workbench/infra/themes";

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
  /** Scan the project for junk. Cached until the project changes; pass fresh to rescan. */
  cleanScan(fresh?: boolean): Promise<ScanResult>;
  /** Apply these findings on a branch, run the project's checks, merge only if they pass. */
  cleanApply(ids: string[]): Promise<QuarantineResult>;
  /** Mark a finding as not junk; it is not raised again. */
  cleanIgnore(id: string): Promise<ScanResult>;
  /** Accounts, resources, env (names only), next steps. */
  infraStatus(): Promise<InfraStatus>;
  meters(): Promise<Meter[]>;
  /** Check a token with the provider and keep it in the OS keychain. */
  connectAccount(id: ProviderId, token: string): Promise<InfraStatus>;
  disconnectAccount(id: ProviderId): Promise<InfraStatus>;
  /** Run the next steps; each shows up as a card in the step stack first. */
  provision(ids?: string[]): Promise<InfraStatus>;
  shipCheck(quick?: boolean): Promise<ShipReport>;
  /** Ship check (unless one just ran), then a Deploy card, then push, build and wait. */
  deploy(): Promise<DeployResult>;
  designLint(): Promise<DesignFinding[]>;
  /** Write a starter theme through a card. */
  applyTheme(id: string): Promise<{ ok: boolean; path?: string; message: string }>;
  /** Where the app runs; only before one is linked. */
  setHost(host: "vercel" | "render"): Promise<InfraStatus>;
  /** The Idea Room as it stands, or null. */
  idea(): Promise<IdeaRoomState | null>;
  /** Start (or restart) the room and score the ideas. In a project, it asks what to build next. */
  ideaCompare(input: { profile: Profile; ideas: string[]; existing: boolean }): Promise<IdeaRoomState>;
  ideaRescore(id: string, s: { value?: number; effort?: number }): Promise<IdeaRoomState>;
  /** Pick one idea; the brief is drafted from it. */
  ideaPick(id: string): Promise<IdeaRoomState>;
  ideaEditBrief(patch: Partial<Brief>): Promise<IdeaRoomState>;
  /** Write BRIEF.md into the open project, through a card. */
  ideaSave(): Promise<{ ok: boolean; message: string }>;
  /** Start a new project folder from the brief and open it. */
  ideaNewProject(): Promise<ProjectInfo | null>;
  ideaReset(): Promise<null>;
  brief(): Promise<Brief | null>;
  recap(): Promise<Recap>;
  recapAnswer(answers: RecapAnswer[]): Promise<AnswerResult[]>;
  recapSave(): Promise<{ ok: boolean; message: string }>;
  sprint(): Promise<SprintStatus>;
  sprintStart(deadline: string, opts: { questions: boolean; keepWarm: boolean }): Promise<SprintStatus>;
  sprintUpdate(patch: { questions?: boolean; keepWarm?: boolean }): Promise<SprintStatus>;
  sprintStop(): Promise<SprintStatus>;
  /** Move these steps out of the first slice. */
  sprintCut(titles: string[]): Promise<SprintStatus>;
  /** README.md with the Build Map as its diagram, through a card. */
  writeReadme(): Promise<{ ok: boolean; message: string }>;
  /** Toolchain doctor: git, Node, package manager, uv, Python, folder. Cached; pass fresh to check again. */
  doctor(fresh?: boolean): Promise<DoctorReport>;
  /** Run one item's fix through a card in the step stack, then check again. */
  doctorFix(id: string): Promise<{ ok: boolean; message: string; report: DoctorReport }>;
  appInfo(): Promise<{ version: string; platform: string; packaged: boolean; crashServer: boolean }>;
  updateStatus(): Promise<UpdateStatus>;
  updateCheck(): Promise<UpdateStatus>;
  updateDownload(): Promise<UpdateStatus>;
  /** Restart into the downloaded version. Refused while a step is running. */
  updateInstall(): Promise<UpdateStatus>;
  /** Crash reports saved on this computer, newest first, exactly as they would be sent. */
  crashList(): Promise<CrashReport[]>;
  crashRemove(id: string): Promise<CrashReport[]>;
  crashClear(): Promise<CrashReport[]>;
  /** Send unsent reports now (only when crash reports are on). */
  crashSend(): Promise<{ sent: number; reason?: string }>;
  /** The UI hit an error it could not handle. */
  reportError(message: string, stack?: string): Promise<void>;
  account(): Promise<AccountStatus>;
  /** Start GitHub sign-in: opens github.com/login/device and returns the code to type there. */
  accountSignIn(): Promise<AccountStatus>;
  accountCancelSignIn(): Promise<AccountStatus>;
  accountSignOut(): Promise<AccountStatus>;
  /** Opens the hosted payment page in your browser: Razorpay (UPI Autopay or card) for INR, Stripe for USD. */
  accountCheckout(currency: "INR" | "USD"): Promise<void>;
  /** Stop renewing; Pro stays until the end of the paid period. */
  accountCancelPro(): Promise<AccountStatus>;
  /** Save everything the server holds about you to a file you choose. */
  accountExport(): Promise<{ saved: boolean }>;
  /** Erase your account on the server. Type your GitHub login to confirm. */
  accountDelete(confirmLogin: string): Promise<AccountStatus>;
  /** Version, OS, toolchain and agent status for a bug report: no paths, names or keys. */
  diagnostics(): Promise<string>;
  /** Open the place to report a problem or ask for help. */
  openSupport(): Promise<void>;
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
  "cleanScan",
  "cleanApply",
  "cleanIgnore",
  "infraStatus",
  "meters",
  "connectAccount",
  "disconnectAccount",
  "provision",
  "shipCheck",
  "deploy",
  "designLint",
  "applyTheme",
  "setHost",
  "idea",
  "ideaCompare",
  "ideaRescore",
  "ideaPick",
  "ideaEditBrief",
  "ideaSave",
  "ideaNewProject",
  "ideaReset",
  "brief",
  "recap",
  "recapAnswer",
  "recapSave",
  "sprint",
  "sprintStart",
  "sprintUpdate",
  "sprintStop",
  "sprintCut",
  "writeReadme",
  "doctor",
  "doctorFix",
  "appInfo",
  "updateStatus",
  "updateCheck",
  "updateDownload",
  "updateInstall",
  "crashList",
  "crashRemove",
  "crashClear",
  "crashSend",
  "reportError",
  "account",
  "accountSignIn",
  "accountCancelSignIn",
  "accountSignOut",
  "accountCheckout",
  "accountCancelPro",
  "accountExport",
  "accountDelete",
  "diagnostics",
  "openSupport",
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
  questions: true,
  updates: "ask",
  crashReports: false,
};
