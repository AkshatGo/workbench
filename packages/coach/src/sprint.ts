import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkpoint, Gate, workbenchDir, type Approver } from "@workbench/core";
import type { BuildMap, MapBox } from "@workbench/map";
import type { Brief, ScopeCut, SliceStep, SprintSettings, WarmPing } from "./types.ts";

/**
 * Sprint mode: a setting for any deadline (a demo, a launch, a hackathon).
 * A timer, a scope cutter, questions off, keep-warm for the deploy, and a
 * README with the Build Map as its architecture diagram.
 */
const file = (root: string) => path.join(workbenchDir(root), "sprint.json");

export function loadSprint(root: string): SprintSettings | null {
  try {
    const s = JSON.parse(readFileSync(file(root), "utf8")) as SprintSettings;
    return s && typeof s.deadline === "string" ? s : null;
  } catch {
    return null;
  }
}

export function startSprint(root: string, deadline: Date, opts: Partial<Pick<SprintSettings, "questions" | "keepWarm">> = {}, now = new Date()): SprintSettings {
  if (!(deadline.getTime() > now.getTime())) throw new Error("The deadline must be in the future.");
  const s: SprintSettings = { on: true, startedAt: now.toISOString(), deadline: deadline.toISOString(), questions: opts.questions ?? false, keepWarm: opts.keepWarm ?? true };
  mkdirSync(path.dirname(file(root)), { recursive: true });
  writeFileSync(file(root), JSON.stringify(s, null, 2) + "\n");
  return s;
}

export function updateSprint(root: string, patch: Partial<Pick<SprintSettings, "questions" | "keepWarm" | "on">>): SprintSettings | null {
  const s = loadSprint(root);
  if (!s) return null;
  const next = { ...s, ...patch };
  writeFileSync(file(root), JSON.stringify(next, null, 2) + "\n");
  return next;
}

export function stopSprint(root: string): void {
  updateSprint(root, { on: false });
}

/** Is a sprint running now? One that passed its deadline by more than a day is over. */
export function activeSprint(root: string, now = new Date()): SprintSettings | null {
  const s = loadSprint(root);
  if (!s?.on) return null;
  return Date.parse(s.deadline) + 24 * 3600_000 > now.getTime() ? s : null;
}

export function minutesUntil(s: SprintSettings, now = new Date()): number {
  return Math.round((Date.parse(s.deadline) - now.getTime()) / 60_000);
}

/** "2 h 05 min left", "12 min over". */
export function timerText(s: SprintSettings, now = new Date()): string {
  const m = minutesUntil(s, now);
  const abs = Math.abs(m);
  const t = abs >= 60 ? `${Math.floor(abs / 60)} h ${String(abs % 60).padStart(2, "0")} min` : `${abs} min`;
  return m >= 0 ? `${t} left` : `${t} over`;
}

/**
 * What to drop so the rest fits. Keeps a 30% buffer for the things that always
 * go wrong (deploys, env, one bad bug). Nice-to-haves go first, latest first.
 */
export function scopeCut(brief: Brief, minutesLeft: number): ScopeCut {
  const todo = brief.firstSlice.steps.filter((s) => !s.done);
  const budget = Math.max(0, Math.floor(minutesLeft * 0.7));
  const need = (xs: SliceStep[]) => xs.reduce((a, s) => a + s.minutes, 0);
  const keep = [...todo];
  const drop: SliceStep[] = [];
  for (let i = keep.length - 1; i >= 0 && need(keep) > budget; i--) {
    if (!keep[i]!.must) drop.unshift(...keep.splice(i, 1));
  }
  const needed = need(keep);
  const fits = needed <= budget;
  const message = todo.length === 0
    ? "Every step of the first slice is done. Ship it."
    : fits
      ? drop.length
        ? `Drop ${drop.length} nice-to-have step${drop.length === 1 ? "" : "s"} and the rest fits, with time left for the deploy.`
        : `Everything left fits: about ${needed} min of work for ${minutesLeft} min, with a buffer.`
      : `Even the must-haves need about ${needed} min and you have ${minutesLeft}. Make one of them smaller, or move the deadline.`;
  return { minutesLeft, minutesNeeded: needed, drop, keep, fits, message };
}

/** Move the dropped steps out of the slice and into Out of scope. */
export function applyCut(brief: Brief, drop: string[]): Brief {
  const out = brief.firstSlice.steps.filter((s) => drop.includes(s.title));
  return {
    ...brief,
    firstSlice: { ...brief.firstSlice, steps: brief.firstSlice.steps.filter((s) => !drop.includes(s.title)) },
    outOfScope: [...brief.outOfScope, ...out.map((s) => `${s.title} (cut in Sprint mode)`)],
  };
}


type FetchLike = (url: string, init?: { method?: string; signal?: AbortSignal }) => Promise<{ status: number }>;

/**
 * Keep a free host awake while a sprint runs: a GET every 10 minutes, so the
 * demo does not wait a minute for a cold start. Stops an hour after the deadline.
 * On Render's free plan one always-on service uses about 24 instance hours a day.
 */
export class KeepWarm {
  private timer: ReturnType<typeof setInterval> | null = null;
  readonly pings: WarmPing[] = [];
  constructor(
    private url: string,
    private until: Date,
    private fetchImpl: FetchLike = globalThis.fetch as unknown as FetchLike,
    private everyMs = 10 * 60_000,
  ) {}
  get running(): boolean {
    return this.timer !== null;
  }
  start(onPing?: (p: WarmPing) => void): void {
    if (this.timer) return;
    const tick = async () => {
      if (Date.now() > this.until.getTime() + 3600_000) return this.stop();
      onPing?.(await this.ping());
    };
    void tick();
    this.timer = setInterval(tick, this.everyMs);
    (this.timer as { unref?: () => void }).unref?.();
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
  async ping(): Promise<WarmPing> {
    const t0 = Date.now();
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 90_000);
    try {
      const r = await this.fetchImpl(this.url, { method: "GET", signal: ctl.signal });
      const p = { at: new Date().toISOString(), ok: r.status < 500, status: r.status, ms: Date.now() - t0 };
      this.pings.push(p);
      return p;
    } catch {
      const p = { at: new Date().toISOString(), ok: false, ms: Date.now() - t0 };
      this.pings.push(p);
      return p;
    } finally {
      clearTimeout(to);
    }
  }
}

/** The Build Map as a Mermaid flowchart: renders on GitHub, so the README carries the architecture. */
export function mapMermaid(map: Pick<BuildMap, "boxes" | "edges">): string {
  const LANES: [MapBox["lane"], string][] = [["pages", "Pages"], ["api", "API"], ["data", "Data"], ["ai", "AI"], ["services", "Services"], ["deploy", "Deploy"], ["modules", "Modules"]];
  const ids = new Map<string, string>();
  map.boxes.forEach((b, i) => ids.set(b.id, `n${i}`));
  const esc = (s: string) => s.replace(/"/g, "'").replace(/[<>]/g, "");
  const lines = ["flowchart LR"];
  for (const [lane, title] of LANES) {
    const bs = map.boxes.filter((b) => b.lane === lane && !b.planned);
    if (!bs.length) continue;
    lines.push(`  subgraph ${lane}["${title}"]`);
    for (const b of bs) lines.push(`    ${ids.get(b.id)}["${esc(b.label)}"]`);
    lines.push("  end");
  }
  const seen = new Set<string>();
  for (const e of map.edges) {
    const a = ids.get(e.from);
    const b = ids.get(e.to);
    if (!a || !b || seen.has(a + b)) continue;
    seen.add(a + b);
    lines.push(`  ${a} --> ${b}`);
  }
  return lines.join("\n");
}

export interface ReadmeInput {
  name: string;
  brief?: Brief | null;
  map: Pick<BuildMap, "boxes" | "edges" | "frameworks" | "languages">;
  env: string[];
  url?: string;
  scripts?: Record<string, string>;
  language: "javascript" | "python";
}

export function readmeFor(r: ReadmeInput): string {
  const run =
    r.language === "javascript"
      ? ["npm install", "cp .env.example .env.local   # then fill in the values", r.scripts?.dev ? "npm run dev" : r.scripts?.start ? "npm start" : "node index.js"]
      : ["python -m venv .venv && . .venv/bin/activate", "pip install -r requirements.txt", "cp .env.example .env   # then fill in the values", r.map.frameworks.includes("flask") ? "flask --app app run" : "uvicorn main:app --reload"];
  const b = r.brief;
  return [
    `# ${b?.title ?? r.name}`,
    "",
    b ? `${b.problem}${b.forWho ? ` For ${b.forWho}.` : ""}` : "",
    r.url ? `\n**Live:** ${r.url}` : "",
    "",
    "## How it fits together",
    "",
    "```mermaid",
    mapMermaid(r.map),
    "```",
    "",
    "## Run it",
    "",
    "```bash",
    ...run,
    "```",
    "",
    r.env.length ? `## Environment\n\n${r.env.map((k) => `- \`${k}\``).join("\n")}\n\nValues live in your local env file and on the host, never in git.\n` : "",
    b?.outOfScope.length ? `## Not in this version\n\n${b.outOfScope.map((x) => `- ${x}`).join("\n")}\n` : "",
    "_README written by Workbench from the Build Map._",
    "",
  ]
    .filter((x, i, a) => !(x === "" && a[i - 1] === ""))
    .join("\n");
}

/** Write README.md through a card and a checkpoint. An existing README is replaced only if the developer accepts the diff. */
export async function writeReadme(root: string, content: string, approver: Approver): Promise<{ ok: boolean; message: string }> {
  const gate = new Gate({ root, approver });
  const r = await gate.check({ tool: "Write", input: { file_path: path.join(root, "README.md"), content } });
  if (!r.allowed) return { ok: false, message: r.message ?? "README not written." };
  const text = typeof r.updatedInput?.content === "string" ? r.updatedInput.content : content;
  const existed = existsSync(path.join(root, "README.md"));
  writeFileSync(path.join(root, "README.md"), text);
  await checkpoint(root, { stepId: "readme", title: existed ? "README: rewritten from the Build Map" : "README: written from the Build Map", files: ["README.md"] });
  return { ok: true, message: "Wrote README.md with the Build Map as its diagram." };
}
