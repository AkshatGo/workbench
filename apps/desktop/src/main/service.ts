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
import { buildMap, type BuildMap } from "@workbench/map";
import { DEFAULT_SETTINGS, type AgentStatus, type FileView, type ProjectInfo, type Settings, type StartSession, type TimelineItem, type UiEvent } from "../shared/api.ts";

const MAX_VIEW_BYTES = 512 * 1024;

export interface ServiceDeps {
  /** Where settings live (Electron userData). */
  dataDir: string;
  keys: KeyStore;
  emit: (e: UiEvent) => void;
  /** Override agents (tests). */
  agents?: (apiKey: string | undefined) => AgentAdapter[];
  hookCommand?: string;
}

export class WorkbenchService {
  private root: string | null = null;
  private session: Session | null = null;
  private approver: PendingApprover | null = null;
  private abort: AbortController | null = null;
  private mapCache: BuildMap | null = null;

  constructor(private deps: ServiceDeps) {}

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
    this.mapCache = null;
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
    if (!this.mapCache || fresh) this.mapCache = await buildMap(root);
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

  private async agentList(): Promise<AgentAdapter[]> {
    const key = await this.apiKey();
    return this.deps.agents ? this.deps.agents(key) : agentRegistry({ claude: { apiKey: key }, hookCommand: this.deps.hookCommand });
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
    if (typeof s?.task !== "string" || !s.task.trim()) throw new Error("Describe the task first.");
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

    this.abort = new AbortController();
    this.approver = new PendingApprover((card) => this.deps.emit({ type: "card", card }));
    const mode = s.mode === "pilot" || s.mode === "learn" ? s.mode : "pair";
    const budget = Number.isFinite(s.budgetUsd) && s.budgetUsd > 0 ? Math.min(s.budgetUsd, 100) : 2;
    this.session = new Session(s.task.trim(), { root, agent, mode, approver: this.approver, vault, budgetUsd: budget, owners: new OwnerStore(root), signal: this.abort.signal });
    const session = this.session;

    void (async () => {
      try {
        for await (const e of session.run()) this.deps.emit(e as UiEvent);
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
    if (!this.approver || typeof cardId !== "string") return false;
    return this.approver.answer(cardId, validAnswer(answer));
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
    return this.timeline();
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
      for (const k of ["content", "new_string"]) if (typeof a.input?.[k] === "string") input[k] = a.input[k];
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
  return out;
}
