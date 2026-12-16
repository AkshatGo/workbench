import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { checkpoint, Gate, initRepo, workbenchDir, type Approver } from "@workbench/core";
import type { BuildMap, MapBox } from "@workbench/map";
import { ModelError, type Model } from "./llm.ts";
import type { Brief, Candidate, IdeaRoomState, Profile, SliceStep } from "./types.ts";

/**
 * The Idea Room: a 20-minute guided flow that ends in a one-page brief and a
 * first slice, not an open chat. The developer brings zero to three ideas,
 * says how much time they have, compares on value and effort, and must pick one.
 */
export const TIMEBOX_MINUTES = 20;
export const MAX_IDEAS = 3;

export function newRoom(profile: Profile, ideas: string[], existing = false, now = new Date()): IdeaRoomState {
  return {
    phase: "intake",
    startedAt: now.toISOString(),
    timeboxMinutes: TIMEBOX_MINUTES,
    existing,
    profile: cleanProfile(profile),
    ideas: ideas.map((i) => i.trim()).filter(Boolean).slice(0, MAX_IDEAS),
    candidates: [],
    usd: 0,
  };
}

export function minutesLeft(room: IdeaRoomState, now = new Date()): number {
  return Math.max(0, Math.round(room.timeboxMinutes - (now.getTime() - Date.parse(room.startedAt)) / 60_000));
}

/** What the model needs to know about an existing project to suggest what comes next. */
export interface RepoSummary {
  name: string;
  map: Pick<BuildMap, "frameworks" | "boxes">;
  brief?: Brief | null;
  recent: string[];
}

const SYSTEM = [
  "You help a developer decide what to build and keep it small enough to finish.",
  "Be concrete and plain: short sentences, no hype, no emoji.",
  "Score honestly. Effort is relative to the hours they have: 5 means the first slice will not fit.",
  "A first slice is the smallest version that works end to end for one real user, not a demo of every feature.",
].join(" ");

const CandidateSchema = z.object({
  title: z.string(),
  pitch: z.string(),
  forWho: z.string(),
  value: z.number().int(),
  effort: z.number().int(),
  why: z.string(),
  risk: z.string(),
});
const CompareSchema = z.object({ candidates: z.array(CandidateSchema) });

function profileText(p: Profile): string {
  return [`Time: ${p.hours} hours${p.deadline ? `, deadline ${p.deadline}` : ""}.`, `Skills: ${p.skills || "not given"}.`, `Stack: ${p.stack === "either" ? "JavaScript or Python" : p.stack}.`].join("\n");
}

function repoText(r: RepoSummary): string {
  const lanes = new Map<string, string[]>();
  for (const b of r.map.boxes) lanes.set(b.lane, [...(lanes.get(b.lane) ?? []), b.label]);
  return [
    `Project ${r.name} (${r.map.frameworks.join(", ") || "no framework found"}). What exists:`,
    ...[...lanes].map(([lane, labels]) => `- ${lane}: ${labels.slice(0, 25).join("; ")}`),
    r.brief ? `Its brief: ${r.brief.title}, for ${r.brief.forWho}. Out of scope: ${r.brief.outOfScope.join("; ")}.` : "",
    r.recent.length ? `Recent steps: ${r.recent.slice(0, 10).join("; ")}.` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

const clamp = (n: number) => Math.min(5, Math.max(1, Math.round(Number.isFinite(n) ? n : 3)));
const idOf = (i: number) => String.fromCharCode(97 + i); // a, b, c

/** Score the developer's ideas (or suggest up to three when they bring none). */
export async function compareIdeas(room: IdeaRoomState, model: Model | null, repo?: RepoSummary): Promise<IdeaRoomState> {
  if (!model) {
    if (!room.ideas.length) throw new ModelError("Write at least one idea, or add your Anthropic key so Workbench can suggest some.");
    // Without a model the developer scores their own ideas.
    const candidates: Candidate[] = room.ideas.map((t, i) => ({ id: idOf(i), title: t.split(/[.\n]/)[0]!.slice(0, 80), pitch: t, forWho: "", value: 3, effort: 3, why: "Score it yourself: value to its users, effort for your hours.", risk: "", scoredBy: "you" }));
    return { ...room, phase: "compare", candidates };
  }
  const ask = room.existing
    ? room.ideas.length
      ? `They are deciding what to build next in this project. Score these options:\n${room.ideas.map((t, i) => `${i + 1}. ${t}`).join("\n")}`
      : "They are deciding what to build next in this project. Suggest the three most useful next pieces of work, given what exists."
    : room.ideas.length
      ? `Score these ideas:\n${room.ideas.map((t, i) => `${i + 1}. ${t}`).join("\n")}`
      : "They have no idea yet. Suggest three ideas that fit their skills and time, each useful to a specific group of people.";
  const prompt = [profileText(room.profile), repo ? repoText(repo) : "", ask, `Return at most ${MAX_IDEAS} candidates, in the order given.`].filter(Boolean).join("\n\n");
  const r = await model.json({ system: SYSTEM, prompt, schema: CompareSchema, maxTokens: 4000, effort: "medium" });
  const candidates = r.value.candidates.slice(0, MAX_IDEAS).map((c, i): Candidate => ({ ...c, id: idOf(i), value: clamp(c.value), effort: clamp(c.effort), scoredBy: "model" }));
  if (!candidates.length) throw new ModelError("No candidates came back. Try again, or write your ideas in.");
  return { ...room, phase: "compare", candidates, usd: room.usd + r.usd };
}

/** The developer's scores win over the model's. */
export function rescore(room: IdeaRoomState, id: string, s: { value?: number; effort?: number }): IdeaRoomState {
  return { ...room, candidates: room.candidates.map((c) => (c.id === id ? { ...c, ...(s.value ? { value: clamp(s.value) } : {}), ...(s.effort ? { effort: clamp(s.effort) } : {}), scoredBy: "you" } : c)) };
}

export function pick(room: IdeaRoomState, id: string): IdeaRoomState {
  if (!room.candidates.some((c) => c.id === id)) throw new Error(`No idea ${id}.`);
  return { ...room, picked: id };
}

const BriefSchema = z.object({
  title: z.string(),
  forWho: z.string(),
  problem: z.string(),
  firstSlice: z.object({
    summary: z.string(),
    steps: z.array(z.object({ title: z.string(), prompt: z.string(), minutes: z.number().int(), must: z.boolean() })),
  }),
  outOfScope: z.array(z.string()),
  killQuestions: z.array(z.string()),
  stack: z.object({
    language: z.enum(["javascript", "python"]),
    framework: z.enum(["nextjs", "express", "fastapi", "flask"]),
    data: z.string().nullable(),
    ai: z.string().nullable(),
    host: z.enum(["vercel", "render"]),
  }),
  map: z.object({ pages: z.array(z.string()), api: z.array(z.string()), data: z.array(z.string()), ai: z.array(z.string()), services: z.array(z.string()) }),
});

/** Turn the picked idea into a one-page brief with a first slice. */
export async function draftBrief(room: IdeaRoomState, model: Model | null, repo?: RepoSummary, now = new Date()): Promise<IdeaRoomState> {
  const c = room.candidates.find((x) => x.id === room.picked);
  if (!c) throw new Error("Pick one idea first.");
  if (!model) return { ...room, phase: "brief", brief: blankBrief(c, room.profile, now) };
  const prompt = [
    profileText(room.profile),
    repo ? repoText(repo) : "",
    `They picked: ${c.title}. ${c.pitch} For: ${c.forWho}. Biggest unknown: ${c.risk}`,
    [
      "Write the brief.",
      `- firstSlice.steps: 3 to 6 steps in build order that together fit in ${Math.round(room.profile.hours * 60 * 0.7)} minutes; each prompt is one clear task for a coding agent; mark the ones the slice cannot work without as must.`,
      "- outOfScope: what to leave out of the first slice, so nobody builds it by accident.",
      "- killQuestions: exactly three questions whose bad answer would mean dropping the idea.",
      `- stack: ${room.profile.stack === "either" ? "choose JavaScript or Python by their skills" : `use ${room.profile.stack}`}; Next.js goes on Vercel, Express/Flask/FastAPI servers on Render; data and ai are null when not needed.`,
      "- map: short names of the pages (paths), API routes (\"POST /api/x\"), tables, AI providers and outside services the slice needs.",
      repo ? "- Build on what exists; do not repeat it." : "",
    ]
      .filter(Boolean)
      .join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");
  const r = await model.json({ system: SYSTEM, prompt, schema: BriefSchema, maxTokens: 8000, effort: "medium" });
  const v = r.value;
  const brief: Brief = {
    ...v,
    killQuestions: v.killQuestions.slice(0, 3),
    firstSlice: { summary: v.firstSlice.summary, steps: v.firstSlice.steps.slice(0, 8).map((s) => ({ ...s, minutes: Math.max(5, Math.round(s.minutes)) })) },
    createdAt: now.toISOString(),
  };
  return { ...room, phase: "brief", brief, usd: room.usd + r.usd };
}

/** A brief to fill in by hand, when there is no model. */
export function blankBrief(c: Candidate, p: Profile, now = new Date()): Brief {
  const py = p.stack === "python";
  return {
    title: c.title,
    forWho: c.forWho,
    problem: c.pitch,
    firstSlice: { summary: "", steps: [{ title: "Scaffold the app", prompt: `Scaffold a ${py ? "FastAPI" : "Next.js"} app with one page and a health route.`, minutes: 20, must: true }] },
    outOfScope: [],
    killQuestions: ["", "", ""],
    stack: { language: py ? "python" : "javascript", framework: py ? "fastapi" : "nextjs", data: null, ai: null, host: py ? "render" : "vercel" },
    map: { pages: ["/"], api: [], data: [], ai: [], services: [] },
    createdAt: now.toISOString(),
  };
}

export function briefMarkdown(b: Brief): string {
  const list = (xs: string[]) => (xs.filter(Boolean).length ? xs.filter(Boolean).map((x) => `- ${x}`).join("\n") : "- (none yet)");
  const fw = { nextjs: "Next.js", express: "Express", fastapi: "FastAPI", flask: "Flask" }[b.stack.framework];
  return [
    `# ${b.title}`,
    "",
    `**For:** ${b.forWho}`,
    "",
    `**Problem:** ${b.problem}`,
    "",
    "## First slice",
    "",
    b.firstSlice.summary,
    "",
    ...b.firstSlice.steps.map((s, i) => `${i + 1}. [${s.done ? "x" : " "}] ${s.title}${s.must ? "" : " (nice to have)"} — about ${s.minutes} min`),
    "",
    "## Out of scope",
    "",
    list(b.outOfScope),
    "",
    "## Questions that would kill it",
    "",
    list(b.killQuestions),
    "",
    "## Stack",
    "",
    `${b.stack.language === "python" ? "Python" : "JavaScript"}, ${fw}${b.stack.data ? `, ${b.stack.data}` : ""}${b.stack.ai ? `, ${b.stack.ai}` : ""}, deployed on ${b.stack.host === "vercel" ? "Vercel" : "Render"}.`,
    "",
    `_Written in the Workbench Idea Room on ${b.createdAt.slice(0, 10)}._`,
    "",
  ].join("\n");
}

const briefFile = (root: string) => path.join(workbenchDir(root), "brief.json");

export function loadBrief(root: string): Brief | null {
  try {
    return JSON.parse(readFileSync(briefFile(root), "utf8")) as Brief;
  } catch {
    return null;
  }
}

export function storeBrief(root: string, b: Brief): void {
  mkdirSync(path.dirname(briefFile(root)), { recursive: true });
  writeFileSync(briefFile(root), JSON.stringify(b, null, 2) + "\n");
}

/** Write BRIEF.md through a card and a checkpoint, like any other change to the developer's tree. */
export async function saveBrief(root: string, b: Brief, approver: Approver): Promise<{ ok: boolean; message: string }> {
  const gate = new Gate({ root, approver });
  const content = briefMarkdown(b);
  const r = await gate.check({ tool: "Write", input: { file_path: path.join(root, "BRIEF.md"), content } });
  if (!r.allowed) return { ok: false, message: r.message ?? "Brief not saved." };
  const text = typeof r.updatedInput?.content === "string" ? r.updatedInput.content : content;
  writeFileSync(path.join(root, "BRIEF.md"), text);
  storeBrief(root, b);
  await checkpoint(root, { stepId: "idea-brief", title: `Idea Room: ${b.title}`, files: ["BRIEF.md"] });
  return { ok: true, message: "Saved BRIEF.md. The planned boxes are on the Build Map." };
}

const GITIGNORE = {
  javascript: ["node_modules/", ".next/", "dist/", ".env", ".env.local", ".env*.local", ".vercel/", ""].join("\n"),
  python: ["__pycache__/", "*.pyc", ".venv/", "venv/", ".env", ".pytest_cache/", ""].join("\n"),
};

/**
 * A new project folder from a brief: git, BRIEF.md, NOTES.md and a .gitignore
 * that keeps secrets out. The app itself is the first slice's first step.
 */
export async function createProject(dir: string, b: Brief): Promise<string> {
  const root = path.resolve(dir);
  if (existsSync(root) && readdirSafe(root).some((f) => f !== ".DS_Store")) throw new Error(`${root} is not empty. Pick a new folder.`);
  mkdirSync(root, { recursive: true });
  await initRepo(root);
  writeFileSync(path.join(root, "BRIEF.md"), briefMarkdown(b));
  writeFileSync(path.join(root, "NOTES.md"), `# Notes\n\nWhat you built and learned, one session at a time. Workbench adds to this after each Recap.\n`);
  writeFileSync(path.join(root, ".gitignore"), GITIGNORE[b.stack.language]);
  storeBrief(root, b);
  await checkpoint(root, { stepId: "idea-start", title: `Start ${b.title}`, files: ["BRIEF.md", "NOTES.md", ".gitignore"], body: "From the Workbench Idea Room." });
  return root;
}

function readdirSafe(d: string): string[] {
  try {
    return readdirSync(d);
  } catch {
    return [];
  }
}

export function nextStep(b: Brief): SliceStep | undefined {
  return b.firstSlice.steps.find((s) => !s.done);
}

/** Tick a step off after a session for it ends well. */
export function markStepDone(root: string, title: string): Brief | null {
  const b = loadBrief(root);
  if (!b) return null;
  const next = { ...b, firstSlice: { ...b.firstSlice, steps: b.firstSlice.steps.map((s) => (s.title === title ? { ...s, done: true } : s)) } };
  storeBrief(root, next);
  return next;
}

const normLabel = (s: string) => s.toLowerCase().replace(/^(get|post|put|patch|delete)(,\w+)*\s+/, "").replace(/\/+$/, "").trim() || "/";

/** Boxes the brief plans that the code does not have yet, drawn dashed on the map. */
export function plannedBoxes(b: Brief, map: Pick<BuildMap, "boxes">): MapBox[] {
  const have = new Set(map.boxes.map((x) => `${x.lane}:${normLabel(x.label)}`));
  const out: MapBox[] = [];
  const add = (lane: MapBox["lane"], label: string, detail: string) => {
    const key = `${lane}:${normLabel(label)}`;
    if (!label.trim() || have.has(key)) return;
    have.add(key);
    out.push({ id: `planned:${key}`, lane, label: label.trim(), detail, planned: true });
  };
  for (const p of b.map.pages) add("pages", p, "Planned page");
  for (const a of b.map.api) add("api", a, "Planned route");
  for (const d of b.map.data) add("data", d, "Planned table");
  for (const a of b.map.ai) add("ai", a, "Planned AI provider");
  for (const s of b.map.services) add("services", s, "Planned service");
  return out;
}

function cleanProfile(p: Profile): Profile {
  return { hours: Math.max(0.5, Math.min(1000, Number(p.hours) || 4)), ...(p.deadline ? { deadline: p.deadline } : {}), skills: (p.skills ?? "").trim().slice(0, 300), stack: p.stack === "python" || p.stack === "javascript" ? p.stack : "either" };
}
