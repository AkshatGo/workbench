/**
 * Everything the desktop app does, without Electron. main.ts only wires these
 * methods to IPC, so the whole backend is testable in plain Node.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  agentRegistry,
  git,
  isRepo,
  Ledger,
  isSecretFile,
  listCheckpoints,
  OwnerStore,
  PendingApprover,
  redact,
  repoRoot,
  resolveInside,
  rollback,
  SecretVault,
  Session,
  type AgentAdapter,
  type CardAnswer,
  type KeyStore,
} from "@workbench/core";
import { applyDoctorFix, doctor, runCommand, type DoctorDeps, type DoctorReport } from "@workbench/core";
import { buildMap, type BuildMap } from "@workbench/map";
import { CrashReports } from "./crash.ts";
import { UpdateController, type Updater } from "./updates.ts";
import { Account, type AccountDeps } from "./account.ts";
import { IgnoreStore, quarantine, scan, type QuarantineResult, type ScanResult } from "@workbench/cleanup";
import { applyTheme, deploy, designLint, Infra, providerById, shipCheck, type DeployResult, type Fetch, type InfraStatus, type ProviderId, type ShipReport } from "@workbench/infra";
import {
  activeSprint,
  anthropicModel,
  guardedModel,
  answerRecap,
  applyCut,
  compareIdeas,
  createProject,
  draftBrief,
  gatherRecap,
  KeepWarm,
  loadBrief,
  markStepDone,
  minutesUntil,
  newRoom,
  notesSection,
  pick,
  plannedBoxes,
  readmeFor,
  rescore,
  saveBrief,
  saveNotes,
  scopeCut,
  startSprint,
  stopSprint,
  storeBrief,
  timerText,
  updateSprint,
  writeReadme,
  type AnswerResult,
  type Brief,
  type IdeaRoomState,
  type Model,
  type Profile,
  type Recap,
  type RecapAnswer,
  type RepoSummary,
  type WarmPing,
} from "@workbench/coach";
import { DEFAULT_SETTINGS, type AgentStatus, type FileView, type ProjectInfo, type Settings, type SprintStatus, type StartSession, type TimelineItem, type UiEvent } from "../shared/api.ts";

const MAX_VIEW_BYTES = 512 * 1024;

type Warm = { url: string; kw: KeepWarm; last?: WarmPing };

export interface ServiceDeps {
  /** Where settings live (Electron userData). */
  dataDir: string;
  keys: KeyStore;
  emit: (e: UiEvent) => void;
  /** Override agents (tests). */
  agents?: (apiKey: string | undefined) => AgentAdapter[];
  hookCommand?: string;
  /** Override network calls to providers (tests). */
  fetch?: Fetch;
  /** Override the model the Idea Room and Recap use (tests). */
  model?: (apiKey: string | undefined) => Model | null;
  /** Override how the toolchain doctor sees this machine, and how its fixes run (tests). */
  doctor?: Partial<DoctorDeps>;
  doctorRun?: typeof runCommand;
  /** This build's version, and electron-updater when the app is installed (null in development). */
  version?: string;
  updater?: Updater | null;
  /** Where opted-in crash reports go; null until Workbench's server exists. */
  crashEndpoint?: string | null;
  crashFetch?: ConstructorParameters<typeof CrashReports>[0]["fetch"];
  /** Override keep-warm pings (tests). */
  warmFetch?: (url: string, init?: { method?: string; signal?: AbortSignal }) => Promise<{ status: number }>;
  /** Workbench's server and the licence public key built into this release (empty: no accounts). */
  serverUrl?: string;
  licencePublicKey?: string;
  accountFetch?: AccountDeps["fetch"];
  accountSleep?: AccountDeps["sleep"];
}

export class WorkbenchService {
  private root: string | null = null;
  private session: Session | null = null;
  private approver: PendingApprover | null = null;
  private abort: AbortController | null = null;
  private mapCache: BuildMap | null = null;
  private scanCache: { head: string; result: ScanResult } | null = null;
  private cleaning = false;
  /** Cards from Workbench's own steps (provisioning, deploy, themes), answered in the same step stack. */
  private ownApprover = new PendingApprover((card) => this.deps.emit({ type: "card", card }));
  private infraBusy = false;
  private lastShip: { head: string; report: ShipReport } | null = null;
  private room: IdeaRoomState | null = null;
  private lastRecap: { recap: Recap; results: AnswerResult[] } | null = null;
  private warm: Warm | null = null;
  private doctorCache: { root: string | null; report: DoctorReport } | null = null;
  readonly updates: UpdateController;
  readonly crashes: CrashReports;
  readonly account: Account;

  constructor(private deps: ServiceDeps) {
    this.account = new Account({
      serverUrl: deps.serverUrl ?? "",
      publicKey: deps.licencePublicKey ?? "",
      keys: deps.keys,
      dataDir: deps.dataDir,
      emit: (status) => deps.emit({ type: "account", status }),
      fetch: deps.accountFetch,
      sleep: deps.accountSleep,
      device: `${process.platform}`,
    });
    this.updates = new UpdateController(deps.updater ?? null, {
      version: deps.version ?? "0.0.0",
      policy: async () => (await this.settings()).updates,
      busy: () => !!this.session || this.cleaning || this.infraBusy,
      emit: (status) => deps.emit({ type: "update", status }),
    });
    this.crashes = new CrashReports({
      dir: path.join(deps.dataDir, "crashes"),
      version: deps.version ?? "0.0.0",
      endpoint: deps.crashEndpoint ?? null,
      enabled: async () => (await this.settings()).crashReports,
      projectRoot: () => this.root,
      vault: () => this.crashVault,
      fetch: deps.crashFetch,
    });
  }

  /** Env values of the open project, so a crash report can never carry them. */
  private crashVault: SecretVault | undefined;

  appInfo() {
    return { version: this.deps.version ?? "0.0.0", platform: process.platform, packaged: !!this.deps.updater, crashServer: !!this.deps.crashEndpoint };
  }

  async diagnostics(): Promise<string> {
    const [report, agents, account, settings] = await Promise.all([this.doctor().catch(() => null), this.agents().catch(() => []), this.account.status(), this.settings()]);
    const lines = [
      `Workbench ${this.deps.version ?? "dev"} on ${process.platform} ${process.arch}, Electron ${process.versions.electron ?? "-"}, Node ${process.versions.node}`,
      `Mode ${settings.mode}, agent ${settings.agent}, updates ${settings.updates}, account ${account.state === "signed-in" ? account.plan : account.state}`,
      `Agents: ${agents.map((a) => `${a.id} ${a.available ? "ok" : "missing"}`).join(", ") || "none"}`,
      `Toolchain: ${report ? report.items.map((i) => `${i.id} ${i.status}`).join(", ") : "not checked"}`,
      `Project open: ${this.root ? "yes" : "no"}`,
    ];
    // Only ids and statuses above; still, nothing leaves without the vault's pass.
    return redact(lines.join("\n"), this.crashVault);
  }

  /** Erasing an account needs the GitHub login typed out, so it never happens by a stray click. */
  async accountDelete(confirmLogin: string) {
    const s = await this.account.status();
    if (s.state !== "signed-in" || String(confirmLogin ?? "").trim() !== s.login) throw new Error("Type your GitHub login exactly to confirm.");
    return this.account.deleteAccount();
  }

  async reportError(message: string, stack?: string): Promise<void> {
    const e = new Error(String(message ?? "").slice(0, 1000));
    e.stack = typeof stack === "string" ? stack.slice(0, 8000) : e.message;
    this.crashes.record("renderer", e);
  }

  // ---------- settings ----------
  private get settingsFile() {
    return path.join(this.deps.dataDir, "settings.json");
  }

  async settings(): Promise<Settings> {
    try {
      return { ...DEFAULT_SETTINGS, ...JSON.parse(await readFile(this.settingsFile, "utf8")) };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  async saveSettings(patch: Partial<Settings>): Promise<Settings> {
    const next = { ...(await this.settings()), ...sanitizeSettings(patch) };
    await mkdir(this.deps.dataDir, { recursive: true });
    await writeFile(this.settingsFile, JSON.stringify(next, null, 2));
    return next;
  }

  // ---------- project ----------
  async openProject(dir: string): Promise<ProjectInfo> {
    if (typeof dir !== "string" || !existsSync(dir) || !statSync(dir).isDirectory()) throw new Error("That folder does not exist.");
    if (!(await isRepo(dir))) throw new Error("This folder is not a git repository. Workbench needs git so every step can be undone: run `git init` and make a first commit.");
    if (this.session) throw new Error("Stop the current session before opening another project.");
    this.root = await repoRoot(dir);
    this.doctorCache = null;
    this.crashVault = new SecretVault();
    for (const f of [".env", ".env.local", ".env.development", ".env.production"]) {
      const p = path.join(this.root, f);
      if (existsSync(p)) this.crashVault.addEnvFile(readFileSync(p, "utf8"));
    }
    this.crashVault.add(await this.apiKey());
    this.mapCache = null;
    this.scanCache = null;
    this.lastRecap = null;
    this.lastShip = null;
    void this.syncWarm();
    const s = await this.settings();
    await this.saveSettings({ recent: [this.root, ...s.recent.filter((r) => r !== this.root)].slice(0, 8) });
    return this.project() as Promise<ProjectInfo>;
  }

  async project(): Promise<ProjectInfo | null> {
    if (!this.root) return null;
    const branch = (await git(this.root, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => "HEAD")).trim();
    const status = await git(this.root, ["status", "--porcelain"]).catch(() => "");
    return { root: this.root, name: path.basename(this.root), branch, clean: status.trim() === "" };
  }

  private requireRoot(): string {
    if (!this.root) throw new Error("Open a project first.");
    return this.root;
  }

  async map(fresh = false): Promise<BuildMap> {
    const root = this.requireRoot();
    if (!this.mapCache || fresh) {
      const m = await buildMap(root);
      // What the brief plans but the code does not have yet, drawn dashed.
      const brief = loadBrief(root);
      this.mapCache = brief ? { ...m, boxes: [...m.boxes, ...plannedBoxes(brief, m)] } : m;
    }
    return this.mapCache;
  }

  async readFile(rel: string): Promise<FileView> {
    const root = this.requireRoot();
    const r = typeof rel === "string" ? resolveInside(root, rel) : null;
    if (!r) throw new Error("That file is outside the project.");
    if (isSecretFile(r.rel)) return { path: r.rel, text: "Secrets files are not shown. Their values live in your OS keychain or your provider.", truncated: false };
    const buf = readFileSync(r.abs);
    const truncated = buf.length > MAX_VIEW_BYTES;
    return { path: r.rel, text: redact(buf.subarray(0, MAX_VIEW_BYTES).toString("utf8")), truncated };
  }

  // ---------- agents and sessions ----------
  private async apiKey(): Promise<string | undefined> {
    return (await this.deps.keys.get("anthropic")) ?? undefined;
  }

  /** Your own key first; on Pro without one, Workbench's metered credits. */
  private async modelAccess(): Promise<{ apiKey: string; baseUrl?: string } | null> {
    const key = await this.apiKey();
    if (key) return { apiKey: key };
    return this.account.managed();
  }

  private async agentList(): Promise<AgentAdapter[]> {
    const access = await this.modelAccess();
    if (this.deps.agents) return this.deps.agents(access?.apiKey);
    return agentRegistry({ claude: { apiKey: access?.apiKey, baseUrl: access?.baseUrl }, hookCommand: this.deps.hookCommand });
  }

  async agents(): Promise<AgentStatus[]> {
    const list = await this.agentList();
    return Promise.all(
      list.map(async (a) => {
        const d = await a.detect();
        return { id: a.id, name: a.name, control: a.control, available: d.available, version: d.version, detail: d.detail };
      }),
    );
  }

  async startSession(s: StartSession): Promise<{ sessionId: string }> {
    const root = this.requireRoot();
    if (this.session) throw new Error("A session is already running.");
    if (this.cleaning) throw new Error("Wait for the cleanup checks to finish.");
    if (this.infraBusy) throw new Error("Wait for the infra step to finish.");
    if (typeof s?.task !== "string" || !s.task.trim()) throw new Error("Describe the task first.");
    const health = await this.doctor();
    if (health.blocked) throw new Error(`Fix the setup first: ${health.items.filter((i) => i.blocks && i.status === "fail").map((i) => i.detail).join(" ")}`);
    const agent = (await this.agentList()).find((a) => a.id === s.agent);
    if (!agent) throw new Error(`Unknown agent ${s.agent}.`);
    const d = await agent.detect();
    if (!d.available) throw new Error(`${agent.name} is not ready: ${d.detail ?? "not installed"}.`);

    const vault = new SecretVault();
    for (const f of [".env", ".env.local", ".env.development", ".env.production"]) {
      const p = path.join(root, f);
      if (existsSync(p)) vault.addEnvFile(readFileSync(p, "utf8"));
    }
    vault.add(await this.apiKey());
    vault.add(await this.account.token());

    this.abort = new AbortController();
    this.approver = new PendingApprover((card) => this.deps.emit({ type: "card", card }));
    const mode = s.mode === "pilot" || s.mode === "learn" ? s.mode : "pair";
    const budget = Number.isFinite(s.budgetUsd) && s.budgetUsd > 0 ? Math.min(s.budgetUsd, 100) : 2;
    const settings = await this.settings();
    const sprint = activeSprint(root);
    const questions = sprint ? sprint.questions : settings.questions;
    this.session = new Session(s.task.trim(), { root, agent, mode, approver: this.approver, vault, budgetUsd: budget, owners: new OwnerStore(root), signal: this.abort.signal, ledger: new Ledger(root), questions });
    const session = this.session;
    const step = typeof s.step === "string" ? s.step : null;

    void (async () => {
      try {
        for await (const e of session.run()) {
          // A first-slice step that ended well, with work committed, is ticked off in the brief.
          if (e.type === "done" && e.ok && step && session.record.checkpoints.length) markStepDone(root, step);
          this.deps.emit(e as UiEvent);
        }
      } catch (err) {
        this.deps.emit({ type: "error", message: err instanceof Error ? err.message : String(err) });
      } finally {
        this.session = null;
        this.approver = null;
        this.abort = null;
        this.mapCache = null;
      }
    })();
    return { sessionId: session.record.id };
  }

  async stopSession(): Promise<void> {
    this.approver?.rejectAll("The developer stopped the session.");
    this.abort?.abort();
  }

  async answerCard(cardId: string, answer: CardAnswer): Promise<boolean> {
    if (typeof cardId !== "string") return false;
    const a = validAnswer(answer);
    const own = this.ownApprover.pending().find((c) => c.id === cardId);
    if (own && this.ownApprover.answer(cardId, a)) {
      this.deps.emit({ type: "decided", card: { ...own, status: a.kind === "accept" || a.kind === "edit" ? "accepted" : a.kind === "self" ? "self" : "rejected" } });
      return true;
    }
    if (!this.approver) return false;
    return this.approver.answer(cardId, a);
  }

  async answerQuestion(cardId: string, text: string): Promise<void> {
    if (typeof text === "string") this.session?.answerQuestion(cardId, text.slice(0, 2000));
  }

  // ---------- timeline ----------
  async timeline(): Promise<TimelineItem[]> {
    return listCheckpoints(this.requireRoot(), 100);
  }

  async undo(sha: string): Promise<TimelineItem[]> {
    const root = this.requireRoot();
    if (this.session) throw new Error("Stop the session before undoing a step.");
    const cps = await listCheckpoints(root, 500);
    const cp = cps.find((c) => c.sha === sha);
    if (!cp) throw new Error("That is not a Workbench step.");
    await rollback(root, cp.sha);
    this.mapCache = null;
    this.scanCache = null;
    return this.timeline();
  }

  // ---------- cleanup ----------
  async cleanScan(fresh = false): Promise<ScanResult> {
    const root = this.requireRoot();
    const head = (await git(root, ["rev-parse", "HEAD"]).catch(() => "")).trim();
    if (!fresh && this.scanCache && this.scanCache.head === head) return this.scanCache.result;
    const result = await scan(root);
    // Paths and titles only; evidence quotes code, so redact it like anything else shown.
    for (const f of result.findings) f.evidence = redact(f.evidence);
    this.scanCache = { head, result };
    return result;
  }

  async cleanApply(ids: string[]): Promise<QuarantineResult> {
    const root = this.requireRoot();
    if (this.session) throw new Error("Stop the session before cleaning up.");
    if (this.cleaning) throw new Error("A cleanup is already running.");
    if (!Array.isArray(ids) || ids.length === 0) throw new Error("Choose at least one finding to clean.");
    const current = await this.cleanScan();
    const want = new Set(ids.filter((x) => typeof x === "string"));
    const chosen = current.findings.filter((f) => want.has(f.id) && f.fix);
    if (chosen.length === 0) throw new Error("Those findings are out of date. Scan again.");
    this.cleaning = true;
    try {
      const result = await quarantine(root, chosen, {
        onEvent: (e) => {
          if (e.type === "applied") this.deps.emit({ type: "clean", phase: "applied", applied: e.report.applied.length, skipped: e.report.skipped.map((x) => ({ title: x.finding.title, reason: x.reason })) });
          else if (e.type === "check-start") this.deps.emit({ type: "clean", phase: "check-start", name: e.name, command: e.command });
          else if (e.type === "check-done") this.deps.emit({ type: "clean", phase: "check-done", result: e.result });
          else this.deps.emit({ type: "clean", phase: "baseline", name: e.name });
        },
      });
      this.deps.emit({ type: "clean", phase: "done", result });
      this.mapCache = null;
      this.scanCache = null;
      return result;
    } finally {
      this.cleaning = false;
    }
  }

  async cleanIgnore(id: string): Promise<ScanResult> {
    const root = this.requireRoot();
    const current = await this.cleanScan();
    const f = current.findings.find((x) => x.id === id);
    if (!f) throw new Error("That finding is out of date. Scan again.");
    new IgnoreStore(root).add(f.id, f.title);
    const findings = current.findings.filter((x) => x.id !== id);
    const result = { ...current, findings, junkCount: findings.filter((x) => x.confidence !== "low").length };
    if (this.scanCache) this.scanCache.result = result;
    return result;
  }

  // ---------- infra, ship, deploy ----------
  private infra(): Infra {
    return new Infra({ root: this.requireRoot(), keys: this.deps.keys, approver: this.ownApprover, fetch: this.deps.fetch });
  }

  private async exclusive<T>(what: string, fn: () => Promise<T>): Promise<T> {
    if (this.session) throw new Error(`Stop the session before ${what}.`);
    if (this.cleaning) throw new Error("Wait for the cleanup checks to finish.");
    if (this.infraBusy) throw new Error("Another infra step is running.");
    this.infraBusy = true;
    try {
      return await fn();
    } finally {
      this.infraBusy = false;
      this.mapCache = null;
      this.scanCache = null;
    }
  }

  async infraStatus(): Promise<InfraStatus> {
    return this.infra().status();
  }

  async meters() {
    return this.infra().meter();
  }

  async connectAccount(id: ProviderId, token: string): Promise<InfraStatus> {
    if (!providerById(id)?.info.token || typeof token !== "string") throw new Error("Unknown account.");
    await this.infra().connect(id, token);
    return this.infraStatus();
  }

  async disconnectAccount(id: ProviderId): Promise<InfraStatus> {
    if (!providerById(id)) throw new Error("Unknown account.");
    await this.infra().disconnect(id);
    return this.infraStatus();
  }

  async provision(ids?: string[]): Promise<InfraStatus> {
    const only = Array.isArray(ids) ? ids.filter((x) => typeof x === "string") : undefined;
    return this.exclusive("provisioning", async () => {
      const infra = new Infra({
        root: this.requireRoot(),
        keys: this.deps.keys,
        approver: this.ownApprover,
        fetch: this.deps.fetch,
        onEvent: (e) => {
          if (e.type === "result") this.deps.emit({ type: "infra", ok: e.result.ok, summary: e.result.summary });
          if (e.type === "error") this.deps.emit({ type: "infra", ok: false, summary: e.message });
        },
      });
      await infra.provision(only?.length ? only : undefined);
      return infra.status();
    });
  }

  async shipCheck(quick = false): Promise<ShipReport> {
    return this.exclusive("a Ship check", async () => {
      const root = this.requireRoot();
      const report = await shipCheck(this.infra(), {
        quick: quick === true,
        onEvent: (e) => {
          if (e.type === "item") this.deps.emit({ type: "ship", item: e.item });
          else if (e.type === "check-start") this.deps.emit({ type: "ship-check", name: e.name, command: e.command });
          else if (e.type === "check-done") this.deps.emit({ type: "ship-check", name: e.result.name, command: e.result.command, ok: e.result.ok });
        },
      });
      if (!quick) this.lastShip = { head: (await git(root, ["rev-parse", "HEAD"])).trim(), report };
      return report;
    });
  }

  async deploy(): Promise<DeployResult> {
    const root = this.requireRoot();
    const head = (await git(root, ["rev-parse", "HEAD"])).trim();
    const report = this.lastShip?.head === head ? this.lastShip.report : undefined;
    return this.exclusive("deploying", () =>
      deploy(this.infra(), {
        approver: this.ownApprover,
        report,
        onEvent: (e) => {
          if (e.type === "ship") for (const item of e.report.items) this.deps.emit({ type: "ship", item });
          if (e.type === "pushing") this.deps.emit({ type: "deploy", state: "PUSHING" });
          if (e.type === "state") this.deps.emit({ type: "deploy", state: e.status.state, url: e.status.url });
          if (e.type === "done") this.deps.emit({ type: "deploy", state: e.result.ok ? "READY" : "STOPPED", url: e.result.url, message: e.result.message });
        },
      }).then((r) => (void this.syncWarm(), r)),
    );
  }

  async setHost(host: "vercel" | "render"): Promise<InfraStatus> {
    if (host !== "vercel" && host !== "render") throw new Error("Unknown host.");
    await this.infra().setHost(host);
    return this.infraStatus();
  }

  // ---------- toolchain doctor ----------
  /** What this machine and project need before the first step. Cached until a fix runs or another project opens. */
  async doctor(fresh = false): Promise<DoctorReport> {
    if (!fresh && this.doctorCache && this.doctorCache.root === this.root) return this.doctorCache.report;
    const report = await doctor(this.root, this.deps.doctor);
    this.doctorCache = { root: this.root, report };
    return report;
  }

  /** Run one fix through a card in the step stack, then check again. */
  async doctorFix(id: string): Promise<{ ok: boolean; message: string; report: DoctorReport }> {
    return this.exclusive("changing your setup", async () => {
      const item = (await this.doctor(true)).items.find((i) => i.id === String(id));
      if (!item?.fix) return { ok: false, message: "Nothing to fix there.", report: await this.doctor() };
      const r = await applyDoctorFix(this.root, item, {
        approver: this.ownApprover,
        run: this.deps.doctorRun,
        onData: (stream, text) => this.deps.emit({ type: "output", stream, text }),
      });
      if (r.output) this.deps.emit({ type: "infra", ok: r.ok, summary: r.message });
      const report = await this.doctor(true);
      const still = report.items.find((i) => i.id === item.id);
      const restart = r.ok && still && still.status !== "ok" && item.fix?.kind === "command" && item.fix.cwd === "home";
      return { ok: r.ok, message: restart ? `${r.message} Restart Workbench so it picks up the new PATH.` : r.message, report };
    });
  }

  // ---------- Idea Room ----------
  private async model(): Promise<Model | null> {
    const access = await this.modelAccess();
    const m = this.deps.model ? this.deps.model(access?.apiKey) : access ? anthropicModel(access.apiKey, undefined, access.baseUrl ? { baseURL: access.baseUrl } : {}) : null;
    // The project's env values and Workbench's own keys never reach the model, whatever a flow forgot.
    const vault = this.crashVault?.clone() ?? new SecretVault();
    vault.add(access?.apiKey);
    return m ? guardedModel(m, vault) : null;
  }

  private get roomFile() {
    return path.join(this.deps.dataDir, "idea.json");
  }

  private async keepRoom(room: IdeaRoomState | null): Promise<IdeaRoomState | null> {
    this.room = room;
    await mkdir(this.deps.dataDir, { recursive: true });
    await writeFile(this.roomFile, JSON.stringify(room));
    return room;
  }

  async idea(): Promise<IdeaRoomState | null> {
    if (!this.room) {
      try {
        this.room = JSON.parse(await readFile(this.roomFile, "utf8")) as IdeaRoomState | null;
      } catch {
        this.room = null;
      }
    }
    return this.room;
  }

  private async repoSummary(): Promise<RepoSummary | undefined> {
    if (!this.root) return undefined;
    return { name: path.basename(this.root), map: await this.map(), brief: loadBrief(this.root), recent: (await listCheckpoints(this.root, 10)).map((c) => c.title) };
  }

  async ideaCompare(input: { profile: Profile; ideas: string[]; existing: boolean }): Promise<IdeaRoomState> {
    const ideas = Array.isArray(input?.ideas) ? input.ideas.filter((x) => typeof x === "string").map((x) => x.slice(0, 1000)) : [];
    const p = input?.profile ?? ({} as Profile);
    const profile: Profile = { hours: Number(p.hours), skills: typeof p.skills === "string" ? p.skills : "", stack: p.stack, ...(typeof p.deadline === "string" ? { deadline: p.deadline } : {}) };
    const existing = input?.existing === true && !!this.root;
    const room = await compareIdeas(newRoom(profile, ideas, existing), await this.model(), existing ? await this.repoSummary() : undefined);
    return (await this.keepRoom(room))!;
  }

  private async requireRoom(): Promise<IdeaRoomState> {
    const r = await this.idea();
    if (!r) throw new Error("Start the Idea Room first.");
    return r;
  }

  async ideaRescore(id: string, sc: { value?: number; effort?: number }): Promise<IdeaRoomState> {
    const r = rescore(await this.requireRoom(), String(id), { value: Number(sc?.value) || undefined, effort: Number(sc?.effort) || undefined });
    return (await this.keepRoom(r))!;
  }

  async ideaPick(id: string): Promise<IdeaRoomState> {
    const room = await this.requireRoom();
    const r = await draftBrief(pick(room, String(id)), await this.model(), room.existing ? await this.repoSummary() : undefined);
    return (await this.keepRoom(r))!;
  }

  async ideaEditBrief(patch: Partial<Brief>): Promise<IdeaRoomState> {
    const room = await this.requireRoom();
    if (!room.brief) throw new Error("Pick an idea first.");
    return (await this.keepRoom({ ...room, brief: cleanBrief(room.brief, patch) }))!;
  }

  async ideaSave(): Promise<{ ok: boolean; message: string }> {
    const room = await this.requireRoom();
    if (!room.brief) throw new Error("Pick an idea first.");
    const root = this.requireRoot();
    const r = await this.exclusive("saving the brief", () => saveBrief(root, room.brief!, this.ownApprover));
    if (r.ok) await this.keepRoom({ ...room, phase: "saved" });
    return r;
  }

  suggestedProjectName(): string {
    const t = this.room?.brief?.title ?? "new-project";
    return t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "new-project";
  }

  async ideaNewProject(dir: string): Promise<ProjectInfo> {
    const room = await this.requireRoom();
    if (!room.brief) throw new Error("Pick an idea first.");
    if (typeof dir !== "string" || !path.isAbsolute(dir)) throw new Error("Choose a folder.");
    const root = await createProject(dir, room.brief);
    await this.keepRoom({ ...room, phase: "saved" });
    return this.openProject(root);
  }

  async ideaReset(): Promise<null> {
    await this.keepRoom(null);
    return null;
  }

  async brief(): Promise<Brief | null> {
    return this.root ? loadBrief(this.root) : null;
  }

  // ---------- Recap ----------
  async recap(): Promise<Recap> {
    const root = this.requireRoot();
    if (this.session) throw new Error("Finish the session first; the Recap looks back on it.");
    const sprint = activeSprint(root);
    const questions = sprint ? sprint.questions : (await this.settings()).questions;
    const vault = new SecretVault();
    for (const f of [".env", ".env.local"]) if (existsSync(path.join(root, f))) vault.addEnvFile(readFileSync(path.join(root, f), "utf8"));
    const recap = await gatherRecap(root, { model: await this.model(), questions, vault });
    this.lastRecap = { recap, results: [] };
    // The answer key stays here: the UI gets it only after the developer answers.
    return { ...recap, questions: recap.questions.map((q) => ({ ...q, answer: -1, explain: "" })) };
  }

  async recapAnswer(answers: RecapAnswer[]): Promise<AnswerResult[]> {
    if (!this.lastRecap) throw new Error("Open the Recap first.");
    const clean = (Array.isArray(answers) ? answers : []).filter((a) => a && typeof a.id === "string" && (a.choice === "skip" || Number.isInteger(a.choice)));
    const results = answerRecap(this.requireRoot(), this.lastRecap.recap, clean);
    this.lastRecap.results = results;
    return results;
  }

  async recapSave(): Promise<{ ok: boolean; message: string }> {
    if (!this.lastRecap) throw new Error("Open the Recap first.");
    const { recap, results } = this.lastRecap;
    const sha = await saveNotes(this.requireRoot(), notesSection(recap, results), recap.task);
    this.lastRecap = null;
    return { ok: true, message: sha ? "Added to NOTES.md as one step." : "NOTES.md is up to date." };
  }

  // ---------- Sprint mode ----------
  async sprint(): Promise<SprintStatus> {
    const root = this.requireRoot();
    const s = activeSprint(root);
    const brief = loadBrief(root);
    const left = s ? minutesUntil(s) : null;
    return {
      settings: s,
      minutesLeft: left,
      timer: s ? timerText(s) : null,
      cut: s && brief ? scopeCut(brief, Math.max(0, left ?? 0)) : null,
      warm: this.warm ? { url: this.warm.url, running: this.warm.kw.running, ...(this.warm.last ? { last: this.warm.last } : {}) } : null,
    };
  }

  async sprintStart(deadline: string, opts: { questions: boolean; keepWarm: boolean }): Promise<SprintStatus> {
    const d = new Date(String(deadline));
    if (Number.isNaN(d.getTime())) throw new Error("Pick a deadline.");
    startSprint(this.requireRoot(), d, { questions: opts?.questions === true, keepWarm: opts?.keepWarm !== false });
    await this.syncWarm();
    return this.sprint();
  }

  async sprintUpdate(patch: { questions?: boolean; keepWarm?: boolean }): Promise<SprintStatus> {
    const p: { questions?: boolean; keepWarm?: boolean } = {};
    if (typeof patch?.questions === "boolean") p.questions = patch.questions;
    if (typeof patch?.keepWarm === "boolean") p.keepWarm = patch.keepWarm;
    updateSprint(this.requireRoot(), p);
    await this.syncWarm();
    return this.sprint();
  }

  async sprintStop(): Promise<SprintStatus> {
    stopSprint(this.requireRoot());
    await this.syncWarm();
    return this.sprint();
  }

  async sprintCut(titles: string[]): Promise<SprintStatus> {
    const root = this.requireRoot();
    const brief = loadBrief(root);
    if (!brief) throw new Error("There is no brief to cut. Make one in the Idea Room.");
    storeBrief(root, applyCut(brief, (Array.isArray(titles) ? titles : []).filter((t) => typeof t === "string")));
    this.mapCache = null;
    return this.sprint();
  }

  /** Keep-warm runs while a sprint with keep-warm is on and something is live. */
  private async syncWarm(): Promise<void> {
    const root = this.root;
    const s = root ? activeSprint(root) : null;
    let url: string | undefined;
    if (root && s?.keepWarm) {
      const resources = (await this.infra().status().catch(() => null))?.resources ?? [];
      url = [...resources].reverse().find((r) => r.kind === "deployment" || (r.provider === "render" && r.kind === "service"))?.url;
    }
    if (this.warm && (!url || this.warm.url !== url)) {
      this.warm.kw.stop();
      this.warm = null;
    }
    if (url && s && !this.warm) {
      const kw = new KeepWarm(url, new Date(s.deadline), this.deps.warmFetch);
      const w: Warm = { url, kw };
      this.warm = w;
      kw.start((ping) => {
        w.last = ping;
        this.deps.emit({ type: "warm", url, ping });
      });
    }
  }

  /** Stop timers (window closing, tests). */
  dispose(): void {
    this.warm?.kw.stop();
    this.warm = null;
  }

  async writeReadme(): Promise<{ ok: boolean; message: string }> {
    const root = this.requireRoot();
    return this.exclusive("writing the README", async () => {
      const infra = this.infra();
      const [map, status, ctx] = await Promise.all([buildMap(root), infra.status(), infra.context()]);
      const live = [...status.resources].reverse().find((r) => r.kind === "deployment" || (r.provider === "render" && r.kind === "service"));
      const md = readmeFor({ name: ctx.name, brief: loadBrief(root), map, env: status.env.map((e) => e.key), url: live?.url, scripts: ctx.scripts, language: ctx.language });
      return writeReadme(root, md, this.ownApprover);
    });
  }

  async designLint() {
    return designLint(this.requireRoot());
  }

  async applyTheme(id: string) {
    if (typeof id !== "string") throw new Error("Unknown theme.");
    return this.exclusive("applying a theme", () => applyTheme(this.requireRoot(), id, this.ownApprover));
  }

  // ---------- ownership ----------
  async owners(): Promise<string[]> {
    return new OwnerStore(this.requireRoot()).list();
  }

  async setOwner(rel: string, mine: boolean): Promise<string[]> {
    const root = this.requireRoot();
    const r = typeof rel === "string" ? resolveInside(root, rel) : null;
    if (!r || r.rel === ".") throw new Error("That path is outside the project.");
    const o = new OwnerStore(root);
    o.set(rel.endsWith("/") ? r.rel + "/" : r.rel, mine === true);
    this.scanCache = null;
    return o.list();
  }

  // ---------- key ----------
  async keyStatus() {
    const k = await this.apiKey();
    return { set: !!k, hint: k ? `…${k.slice(-4)}` : undefined, backend: this.deps.keys.backend };
  }

  async setKey(value: string) {
    const v = typeof value === "string" ? value.trim() : "";
    if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(v)) throw new Error("That does not look like an Anthropic API key (it starts with sk-ant-).");
    await this.deps.keys.set("anthropic", v);
    return this.keyStatus();
  }

  async clearKey() {
    await this.deps.keys.delete("anthropic");
    return { set: false, backend: this.deps.keys.backend };
  }
}

function validAnswer(a: CardAnswer): CardAnswer {
  if (!a || typeof a !== "object") return { kind: "reject" };
  const note = "note" in a && typeof a.note === "string" ? a.note.slice(0, 4000) : undefined;
  switch (a.kind) {
    case "accept":
      return { kind: "accept" };
    case "self":
      return note ? { kind: "self", note } : { kind: "self" };
    case "edit": {
      const input: Record<string, unknown> = {};
      for (const k of ["content", "new_string", "name", "region_id"]) if (typeof a.input?.[k] === "string") input[k] = a.input[k];
      return Object.keys(input).length ? { kind: "edit", input } : { kind: "reject" };
    }
    default:
      return note ? { kind: "reject", note } : { kind: "reject" };
  }
}

function sanitizeSettings(p: Partial<Settings>): Partial<Settings> {
  const out: Partial<Settings> = {};
  if (p.theme === "paper" || p.theme === "ink" || p.theme === "system") out.theme = p.theme;
  if (p.density === "compact" || p.density === "comfortable") out.density = p.density;
  if (typeof p.agent === "string" && /^[\w-]{1,40}$/.test(p.agent)) out.agent = p.agent;
  if (p.mode === "pilot" || p.mode === "pair" || p.mode === "learn") out.mode = p.mode;
  if (typeof p.budgetUsd === "number" && p.budgetUsd > 0 && p.budgetUsd <= 100) out.budgetUsd = p.budgetUsd;
  if (Array.isArray(p.recent)) out.recent = p.recent.filter((r) => typeof r === "string").slice(0, 8);
  if (typeof p.questions === "boolean") out.questions = p.questions;
  if (p.updates === "ask" || p.updates === "auto" || p.updates === "off") out.updates = p.updates;
  if (typeof p.crashReports === "boolean") out.crashReports = p.crashReports;
  return out;
}

const str = (v: unknown, max = 500) => (typeof v === "string" ? v.slice(0, max) : undefined);
const strs = (v: unknown, n = 12) => (Array.isArray(v) ? v.filter((x) => typeof x === "string").map((x) => x.slice(0, 300)).slice(0, n) : undefined);

/** The developer edits the brief from the UI: keep only well-formed fields. */
function cleanBrief(b: Brief, p: Partial<Brief>): Brief {
  const next: Brief = { ...b };
  if (str(p.title, 120) !== undefined) next.title = str(p.title, 120)!;
  if (str(p.forWho) !== undefined) next.forWho = str(p.forWho)!;
  if (str(p.problem, 1000) !== undefined) next.problem = str(p.problem, 1000)!;
  if (strs(p.outOfScope)) next.outOfScope = strs(p.outOfScope)!;
  if (strs(p.killQuestions, 3)) next.killQuestions = strs(p.killQuestions, 3)!;
  if (p.firstSlice && typeof p.firstSlice === "object") {
    const steps = Array.isArray(p.firstSlice.steps)
      ? p.firstSlice.steps
          .filter((x) => x && typeof x.title === "string" && typeof x.prompt === "string")
          .slice(0, 12)
          .map((x) => ({ title: x.title.slice(0, 120), prompt: x.prompt.slice(0, 2000), minutes: Math.max(5, Math.min(600, Math.round(Number(x.minutes) || 30))), must: x.must === true, ...(x.done ? { done: true } : {}) }))
      : b.firstSlice.steps;
    next.firstSlice = { summary: str(p.firstSlice.summary, 1000) ?? b.firstSlice.summary, steps };
  }
  return next;
}
