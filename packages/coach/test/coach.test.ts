import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkpoint, Ledger, saveSessionRecord, type Approver, type CardAnswer, type SessionRecord, type StepCard } from "@workbench/core";
import { buildMap } from "@workbench/map";
import {
  answerRecap,
  applyCut,
  briefMarkdown,
  compareIdeas,
  createProject,
  draftBrief,
  gatherRecap,
  KeepWarm,
  loadBrief,
  mapMermaid,
  markStepDone,
  minutesLeft,
  newRoom,
  nextStep,
  notesSection,
  pick,
  plannedBoxes,
  readmeFor,
  rescore,
  saveBrief,
  saveNotes,
  scopeCut,
  scriptedModel,
  startSprint,
  activeSprint,
  timerText,
  writeReadme,
  type Brief,
} from "../src/index.ts";

const FIXTURES = path.resolve(import.meta.dirname, "../../../fixtures");

class Answers implements Approver {
  seen: StepCard[] = [];
  constructor(private pick: (c: StepCard) => CardAnswer = () => ({ kind: "accept" })) {}
  async review(card: StepCard) {
    this.seen.push(card);
    return this.pick(card);
  }
}

function repoFrom(fixture: string) {
  const dir = mkdtempSync(path.join(tmpdir(), "wb-coach-"));
  cpSync(path.join(FIXTURES, fixture), dir, { recursive: true });
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  return { dir, git };
}

const BRIEF_REPLY = {
  title: "Clinic queue",
  forWho: "small clinics in Pune",
  problem: "Patients wait without knowing their turn.",
  firstSlice: {
    summary: "A receptionist adds a patient; the patient sees their place on a page.",
    steps: [
      { title: "Scaffold the app", prompt: "Scaffold a Next.js app with one page.", minutes: 20, must: true },
      { title: "Queue table and add route", prompt: "Add a queue table and POST /api/queue.", minutes: 40, must: true },
      { title: "Patient status page", prompt: "Add /q/[id] showing the place in line.", minutes: 30, must: true },
      { title: "SMS when it is your turn", prompt: "Send an SMS when the patient is next.", minutes: 60, must: false },
    ],
  },
  outOfScope: ["Payments", "Doctor accounts"],
  killQuestions: ["Will receptionists type names in during a rush?", "Do patients keep the link open?", "Is there wifi at the desk?", "extra"],
  stack: { language: "javascript", framework: "nextjs", data: "Postgres (Neon)", ai: null, host: "vercel" },
  map: { pages: ["/", "/q/[id]"], api: ["POST /api/queue"], data: ["queue"], ai: [], services: ["SMS"] },
};

describe("Idea Room", () => {
  it("compares ideas on value and effort, makes you pick one, and ends in a brief with a first slice", async () => {
    const model = scriptedModel([
      { candidates: [
        { title: "Clinic queue", pitch: "Live queue for clinics.", forWho: "small clinics", value: 5, effort: 2, why: "Real daily pain; CRUD plus one page.", risk: "Receptionist adoption" },
        { title: "Recipe scaler", pitch: "Scale recipes.", forWho: "home cooks", value: 2, effort: 1, why: "Nice, not needed.", risk: "Low value" },
        { title: "Fourth", pitch: "x", forWho: "y", value: 9, effort: 0, why: "", risk: "" },
        { title: "Fifth", pitch: "x", forWho: "y", value: 3, effort: 3, why: "", risk: "" },
      ] },
      BRIEF_REPLY,
    ]);
    const t0 = new Date("2026-12-16T10:00:00Z");
    let room = newRoom({ hours: 6, skills: "React, some SQL", stack: "either" }, ["clinic queue", "recipe scaler", "", "a", "b"], false, t0);
    expect(room.ideas).toEqual(["clinic queue", "recipe scaler", "a"]);
    expect(minutesLeft(room, new Date("2026-12-16T10:05:00Z"))).toBe(15);

    room = await compareIdeas(room, model);
    expect(room.phase).toBe("compare");
    expect(room.candidates.map((c) => [c.id, c.value, c.effort])).toEqual([["a", 5, 2], ["b", 2, 1], ["c", 5, 1]]); // clamped to 1..5, at most three
    expect(model.prompts[0]).toContain("Time: 6 hours");

    room = rescore(room, "b", { value: 4 });
    expect(room.candidates[1]).toMatchObject({ value: 4, scoredBy: "you" });
    await expect(draftBrief(room, model)).rejects.toThrow(/Pick one/);
    room = pick(room, "a");
    room = await draftBrief(room, model, undefined, t0);
    expect(room.phase).toBe("brief");
    expect(room.brief!.killQuestions).toHaveLength(3);
    expect(model.prompts[1]).toContain(`${Math.round(6 * 60 * 0.7)} minutes`);
    const md = briefMarkdown(room.brief!);
    expect(md).toContain("# Clinic queue");
    expect(md).toContain("4. [ ] SMS when it is your turn (nice to have) — about 60 min");
    expect(md).toContain("JavaScript, Next.js, Postgres (Neon), deployed on Vercel.");
  });

  it("works without a model: you score your own ideas and fill the brief", async () => {
    let room = newRoom({ hours: 3, skills: "", stack: "python" }, ["Expense splitter for hostels"]);
    await expect(compareIdeas(newRoom({ hours: 3, skills: "", stack: "python" }, []), null)).rejects.toThrow(/at least one idea/);
    room = await compareIdeas(room, null);
    expect(room.candidates[0]).toMatchObject({ scoredBy: "you", value: 3, effort: 3 });
    room = await draftBrief(pick(room, "a"), null);
    expect(room.brief!.stack).toMatchObject({ language: "python", framework: "fastapi", host: "render" });
  });

  it("on an existing repo, asks what to build next from the Build Map", async () => {
    const { dir } = repoFrom("next-rag");
    const map = await buildMap(dir);
    const model = scriptedModel([{ candidates: [{ title: "Rate limits", pitch: "Limit /api/ask.", forWho: "you", value: 4, effort: 1, why: "Cheap safety.", risk: "" }] }]);
    await compareIdeas(newRoom({ hours: 2, skills: "", stack: "either" }, [], true), model, { name: "next-rag", map, recent: ["Add ask route"] });
    expect(model.prompts[0]).toContain("what to build next");
    expect(model.prompts[0]).toMatch(/- api: .*\/api\/ask/);
  });

  it("saves BRIEF.md through a card, puts planned boxes on the map, and ticks steps off", async () => {
    const { dir, git } = repoFrom("next-rag");
    const approver = new Answers();
    const brief = { ...BRIEF_REPLY, createdAt: "2026-12-16T10:00:00Z" } as Brief;
    const r = await saveBrief(dir, brief, approver);
    expect(r.ok).toBe(true);
    expect(approver.seen[0]).toMatchObject({ tool: "Write", files: ["BRIEF.md"] });
    expect(git("log", "-1", "--format=%s")).toContain("Idea Room: Clinic queue");
    expect(loadBrief(dir)!.title).toBe("Clinic queue");

    const planned = plannedBoxes(brief, await buildMap(dir));
    expect(planned.every((b) => b.planned)).toBe(true);
    // "/" exists in next-rag already, so it is not planned again.
    expect(planned.map((b) => `${b.lane} ${b.label}`)).toEqual(["pages /q/[id]", "api POST /api/queue", "data queue", "services SMS"]);

    expect(nextStep(brief)!.title).toBe("Scaffold the app");
    expect(nextStep(markStepDone(dir, "Scaffold the app")!)!.title).toBe("Queue table and add route");
  });

  it("does not write BRIEF.md when the developer rejects the card", async () => {
    const { dir } = repoFrom("next-rag");
    const r = await saveBrief(dir, { ...BRIEF_REPLY, createdAt: "x" } as Brief, new Answers(() => ({ kind: "reject" })));
    expect(r.ok).toBe(false);
    expect(existsSync(path.join(dir, "BRIEF.md"))).toBe(false);
  });

  it("starts a new project folder from a brief, with secrets ignored", async () => {
    const dir = path.join(mkdtempSync(path.join(tmpdir(), "wb-new-")), "clinic-queue");
    const root = await createProject(dir, { ...BRIEF_REPLY, createdAt: "2026-12-16T10:00:00Z" } as Brief);
    expect(readFileSync(path.join(root, ".gitignore"), "utf8")).toContain(".env.local");
    expect(readFileSync(path.join(root, "BRIEF.md"), "utf8")).toContain("# Clinic queue");
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" })).toBe("");
    await expect(createProject(dir, BRIEF_REPLY as unknown as Brief)).rejects.toThrow(/not empty/);
  });
});

describe("Recap", () => {
  async function workedOn() {
    const { dir, git } = repoFrom("next-rag");
    const start = git("rev-parse", "HEAD").trim();
    const ask = path.join(dir, "src/app/api/ask/route.ts");
    writeFileSync(ask, readFileSync(ask, "utf8") + "\n// rate limit: 10 a minute\n");
    mkdirSync(path.join(dir, "src/app/api/health"), { recursive: true });
    writeFileSync(path.join(dir, "src/app/api/health/route.ts"), "export async function GET() { return Response.json({ ok: true }); }\n");
    await checkpoint(dir, { stepId: "s1", title: "Add health route and rate limit", files: ["src/app/api/health/route.ts", "src/app/api/ask/route.ts"] });
    const record: SessionRecord = { id: "sess1", task: "Add a health route and rate-limit /api/ask", agent: "claude-sdk", mode: "pair", startedAt: "2026-12-16T10:00:00Z", endedAt: "2026-12-16T10:30:00Z", ok: true, costUsd: 0.4, cards: [], checkpoints: [], answers: [{ cardId: "c", question: "What should the model do when the input is empty?", answer: "Return 400." }], startSha: start };
    saveSessionRecord(dir, record);
    return { dir, git, record };
  }

  it("shows what changed on the map, asks about the change, and skips what you already know", async () => {
    const { dir } = await workedOn();
    const ledger = new Ledger(dir);
    ledger.record("Route handlers in Next.js", "correct");
    ledger.record("route handlers in next.js", "correct"); // now mastered
    const model = scriptedModel([{ questions: [
      { concept: "rate limit window", question: "What happens to the 11th request in a minute?", choices: ["It is queued", "It gets 429", "It is served"], answer: 1, explain: "The limiter rejects it with 429 until the window resets.", file: "app/api/ask/route.ts" },
      { concept: "Route handlers in Next.js", question: "Why GET in route.ts?", choices: ["a", "b"], answer: 0, explain: "x", file: null },
      { concept: "bad", question: "?", choices: ["only one"], answer: 0, explain: "", file: null },
    ] }]);
    const recap = await gatherRecap(dir, { model });
    expect(recap.task).toBe("Add a health route and rate-limit /api/ask");
    expect(recap.commits.map((c) => c.title)).toEqual(["Add health route and rate limit"]);
    expect(recap.map).toEqual(expect.arrayContaining([{ kind: "added", lane: "api", label: "GET /api/health", file: "src/app/api/health/route.ts" }, expect.objectContaining({ kind: "changed", label: expect.stringContaining("/api/ask") })]));
    expect(recap.decisions).toEqual([{ question: "What should the model do when the input is empty?", answer: "Return 400." }]);
    expect(recap.questions.map((q) => q.concept)).toEqual(["rate limit window"]);
    expect(recap.skippedKnown).toEqual(["Route handlers in Next.js"]);
    expect(model.prompts[0]).toContain("route handlers in next.js");
    expect(model.prompts[0]).toContain("+// rate limit: 10 a minute");

    const results = answerRecap(dir, recap, [{ id: recap.questions[0]!.id, choice: 1 }]);
    expect(results[0]).toMatchObject({ outcome: "correct", mastered: false });
    expect(new Ledger(dir).all()["rate limit window"]).toMatchObject({ asked: 1, correct: 1 });
  });

  it("stays quiet in Sprint mode and without a key, and never sends secrets to the model", async () => {
    const { dir } = await workedOn();
    expect((await gatherRecap(dir, { questions: false, model: scriptedModel([]) })).quiet).toMatch(/Sprint mode/);
    expect((await gatherRecap(dir, {})).quiet).toMatch(/Anthropic key/);
    const { dir: d2, git } = repoFrom("next-rag");
    const start = git("rev-parse", "HEAD").trim();
    writeFileSync(path.join(d2, "src/lib/key.ts"), 'export const k = "sk-ant-api03-' + "A".repeat(80) + '";\n');
    await checkpoint(d2, { stepId: "s", title: "oops", files: ["src/lib/key.ts"] });
    const model = scriptedModel([{ questions: [] }]);
    await gatherRecap(d2, { since: start, model });
    expect(model.prompts[0]).not.toContain("A".repeat(80));
  });

  it("appends a dated section to NOTES.md as one step", async () => {
    const { dir, git } = await workedOn();
    const recap = await gatherRecap(dir, { questions: false });
    const section = notesSection(recap, [{ id: "q", concept: "rate limit window", outcome: "wrong", explain: "It gets 429.", correctChoice: "It gets 429", mastered: false }], new Date("2026-12-16T12:00:00Z"));
    expect(section).toContain("## 2026-12-16: Add a health route and rate-limit /api/ask");
    expect(section).toContain("- added api: GET /api/health (src/app/api/health/route.ts)");
    expect(section).toContain("- rate limit window: worth another look. It gets 429.");
    await saveNotes(dir, section, recap.task);
    expect(readFileSync(path.join(dir, "NOTES.md"), "utf8")).toContain("Decisions:");
    expect(git("log", "-1", "--format=%s")).toContain("Recap: Add a health route");
    expect(git("status", "--porcelain")).toBe("");
  });
});

describe("Sprint mode", () => {
  const brief = { ...BRIEF_REPLY, createdAt: "x" } as Brief;
  it("keeps a timer and turns questions off by default", () => {
    const { dir } = repoFrom("next-rag");
    const now = new Date("2026-12-16T10:00:00Z");
    expect(() => startSprint(dir, new Date("2026-12-16T09:00:00Z"), {}, now)).toThrow(/future/);
    const s = startSprint(dir, new Date("2026-12-16T12:05:00Z"), {}, now);
    expect(s).toMatchObject({ on: true, questions: false, keepWarm: true });
    expect(timerText(s, now)).toBe("2 h 05 min left");
    expect(timerText(s, new Date("2026-12-16T12:17:00Z"))).toBe("12 min over");
    expect(activeSprint(dir, now)).not.toBeNull();
    expect(activeSprint(dir, new Date("2026-12-18T10:00:00Z"))).toBeNull();
  });

  it("suggests cutting nice-to-haves first, keeping a buffer, and says when even the must-haves do not fit", () => {
    const tight = scopeCut(brief, 150); // budget 105: 90 of must-haves fits, the 60-minute SMS step does not
    expect(tight).toMatchObject({ fits: true, minutesNeeded: 90 });
    expect(tight.drop.map((s) => s.title)).toEqual(["SMS when it is your turn"]);
    const cut = applyCut(brief, tight.drop.map((s) => s.title));
    expect(cut.firstSlice.steps).toHaveLength(3);
    expect(cut.outOfScope).toContain("SMS when it is your turn (cut in Sprint mode)");
    expect(scopeCut(brief, 60)).toMatchObject({ fits: false });
    expect(scopeCut(brief, 60).message).toMatch(/must-haves need about 90 min/);
    expect(scopeCut(brief, 1000)).toMatchObject({ fits: true, drop: [] });
  });

  it("keeps the live URL warm and stops after the deadline", async () => {
    const urls: string[] = [];
    const kw = new KeepWarm("https://app.onrender.com/health", new Date(Date.now() + 3600_000), async (u) => (urls.push(u), { status: 200 }), 5);
    const pings: boolean[] = [];
    kw.start((p) => pings.push(p.ok));
    await new Promise((r) => setTimeout(r, 30));
    kw.stop();
    expect(kw.running).toBe(false);
    expect(pings.length).toBeGreaterThanOrEqual(2);
    expect(pings.every(Boolean)).toBe(true);
    const late = new KeepWarm("https://x", new Date(Date.now() - 2 * 3600_000), async () => ({ status: 200 }), 5);
    late.start();
    await new Promise((r) => setTimeout(r, 10));
    expect(late.running).toBe(false);
  });

  it("writes a README with the Build Map as a Mermaid diagram, through a card", async () => {
    const { dir, git } = repoFrom("next-rag");
    const map = await buildMap(dir);
    const mm = mapMermaid(map);
    expect(mm.startsWith("flowchart LR")).toBe(true);
    expect(mm).toMatch(/subgraph api\["API"\]/);
    expect(mm).toMatch(/n\d+ --> n\d+/);
    const md = readmeFor({ name: "next-rag", brief, map, env: ["DATABASE_URL"], url: "https://next-rag.vercel.app", scripts: { dev: "next dev" }, language: "javascript" });
    expect(md).toContain("```mermaid");
    expect(md).toContain("**Live:** https://next-rag.vercel.app");
    expect(md).toContain("- `DATABASE_URL`");
    expect(md).toContain("- Payments");
    const approver = new Answers();
    expect((await writeReadme(dir, md, approver)).ok).toBe(true);
    expect(approver.seen[0]!.tool).toBe("Write");
    expect(git("log", "-1", "--format=%s")).toMatch(/^README: /);
  });
});
