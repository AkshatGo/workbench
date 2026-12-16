import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CliAgentAdapter, customPreset, openKeyStore } from "@workbench/core";
import { scriptedModel } from "@workbench/coach";
import { WorkbenchService } from "../src/main/service.ts";
import type { UiEvent } from "../src/shared/api.ts";

function repo(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "wb-desk-"));
  for (const [f, b] of Object.entries(files)) writeFileSync(path.join(dir, f), b);
  const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir });
  g("init", "-q");
  g("config", "core.autocrlf", "false");
  g("add", "-A");
  g("commit", "-q", "-m", "init");
  return dir;
}

/** A fake agent CLI that edits README.md and adds a file. */
function fakeAgent(): CliAgentAdapter {
  const script = path.join(mkdtempSync(path.join(tmpdir(), "wb-fa-")), "agent.mjs");
  writeFileSync(script, `import { writeFileSync } from "node:fs"; writeFileSync("README.md", "edited\\n"); writeFileSync("new.ts", "export const n = 1;\\n");`);
  return new CliAgentAdapter(customPreset("fake", `"${process.execPath}" "${script}" {task}`));
}

async function setup(files: Record<string, string> = { "README.md": "hello\n", ".gitignore": ".env\n" }) {
  const root = repo(files);
  const dataDir = mkdtempSync(path.join(tmpdir(), "wb-data-"));
  const events: UiEvent[] = [];
  const waiters: Array<(e: UiEvent) => boolean> = [];
  const keys = await openKeyStore({ dir: dataDir, forceFile: true });
  const svc = new WorkbenchService({ dataDir, keys, emit: (e) => events.push(e), agents: () => [fakeAgent()] });
  const next = (pred: (e: UiEvent) => boolean, ms = 15000) =>
    new Promise<UiEvent>((resolve, reject) => {
      const t0 = Date.now();
      const tick = () => {
        const hit = events.find(pred);
        if (hit) return resolve(hit);
        if (Date.now() - t0 > ms) return reject(new Error("timed out"));
        setTimeout(tick, 20);
      };
      tick();
    });
  void waiters;
  return { root, svc, events, next, dataDir };
}

describe("desktop backend service", () => {
  it("opens a repo, maps it, runs an agent, applies only accepted cards, and undoes the step", async () => {
    const { root, svc, next } = await setup();
    const p = await svc.openProject(root);
    expect(p).toMatchObject({ name: path.basename(root), clean: true });
    expect((await svc.map()).coverage).toBe("partial");

    await svc.startSession({ task: "edit readme", agent: "fake", mode: "pair", budgetUsd: 1 });
    await expect(svc.startSession({ task: "again", agent: "fake", mode: "pair", budgetUsd: 1 })).rejects.toThrow(/already running/);

    const first = (await next((e) => e.type === "card" && e.card.files[0] === "README.md")) as Extract<UiEvent, { type: "card" }>;
    expect(await svc.answerCard(first.card.id, { kind: "reject", note: "keep it" })).toBe(true);
    const second = (await next((e) => e.type === "card" && e.card.files[0] === "new.ts")) as Extract<UiEvent, { type: "card" }>;
    await svc.answerCard(second.card.id, { kind: "accept" });
    const done = await next((e) => e.type === "done");
    expect(done).toMatchObject({ ok: true });

    expect(readFileSync(path.join(root, "README.md"), "utf8")).toBe("hello\n");
    expect(readFileSync(path.join(root, "new.ts"), "utf8")).toContain("export const n");
    const tl = await svc.timeline();
    expect(tl[0]!.title).toBe("Workbench: edit readme");

    // The session clears asynchronously after `done`.
    await new Promise((r) => setTimeout(r, 50));
    await svc.undo(tl[0]!.sha);
    expect(() => readFileSync(path.join(root, "new.ts"))).toThrow();
  });

  it("applies the developer's edited version of a file", async () => {
    const { root, svc, next } = await setup();
    await svc.openProject(root);
    await svc.startSession({ task: "x", agent: "fake", mode: "pair", budgetUsd: 1 });
    const answered = new Set<string>();
    for (let i = 0; i < 2; i++) {
      const c = (await next((e) => e.type === "card" && !answered.has(e.card.id))) as Extract<UiEvent, { type: "card" }>;
      answered.add(c.card.id);
      await svc.answerCard(c.card.id, c.card.files[0] === "new.ts" ? { kind: "edit", input: { content: "export const n = 2; // mine\n" } } : { kind: "reject" });
    }
    await next((e) => e.type === "done");
    expect(readFileSync(path.join(root, "new.ts"), "utf8")).toBe("export const n = 2; // mine\n");
  });

  it("never shows secrets files or files outside the project", async () => {
    const { root, svc } = await setup({ "README.md": "x\n", ".gitignore": ".env\n" });
    writeFileSync(path.join(root, ".env"), "KEY=sk-ant-api03-" + "s".repeat(40) + "\n");
    writeFileSync(path.join(root, "config.ts"), `export const k = "sk-ant-api03-${"t".repeat(40)}";\n`);
    await svc.openProject(root);
    expect((await svc.readFile(".env")).text).not.toContain("sk-ant");
    expect((await svc.readFile("config.ts")).text).toContain("[REDACTED:anthropic-key]");
    await expect(svc.readFile("../../etc/passwd")).rejects.toThrow(/outside/);
  });

  it("refuses non-git folders and keeps settings sane", async () => {
    const { svc } = await setup();
    await expect(svc.openProject(mkdtempSync(path.join(tmpdir(), "nogit-")))).rejects.toThrow(/not a git repository/);
    const s = await svc.saveSettings({ theme: "ink", budgetUsd: 1e9, agent: "../../evil", mode: "learn" } as never);
    expect(s).toMatchObject({ theme: "ink", budgetUsd: 2, agent: "claude-sdk", mode: "learn" });
  });

  it("validates and stores the API key without ever returning it", async () => {
    const { svc } = await setup();
    await expect(svc.setKey("not-a-key")).rejects.toThrow(/sk-ant-/);
    const k = "sk-ant-api03-" + "k".repeat(40);
    const st = await svc.setKey(k);
    expect(st).toEqual({ set: true, hint: "…kkkk", backend: "file" });
    expect(JSON.stringify(await svc.keyStatus())).not.toContain(k);
  });

  it("marks code as yours without dirtying the repo", async () => {
    const { root, svc } = await setup();
    await svc.openProject(root);
    expect(await svc.setOwner("README.md", true)).toEqual(["README.md"]);
    expect((await svc.project())!.clean).toBe(true);
    await expect(svc.setOwner("../x", true)).rejects.toThrow();
  });

  it("scans for junk, keeps what the developer rejects, and merges a cleanup only after the checks pass", async () => {
    const { svc, events, dataDir } = await setup({ "README.md": "x\n" });
    void dataDir;
    const root = mkdtempSync(path.join(tmpdir(), "wb-desk-clean-"));
    cpSync(path.resolve(import.meta.dirname, "../../../fixtures/messy-js"), root, { recursive: true });
    const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: root, encoding: "utf8" });
    g("init", "-q");
    g("add", "-A");
    g("commit", "-q", "-m", "init");
    await svc.openProject(root);
    const scan = await svc.cleanScan();
    expect(scan.junkCount).toBeGreaterThan(4);
    expect(await svc.cleanScan()).toBe(scan); // cached until HEAD moves
    const env = scan.findings.find((f) => f.kind === "unused-env")!;
    expect((await svc.cleanIgnore(env.id)).findings.some((f) => f.id === env.id)).toBe(false);
    const ids = scan.findings.filter((f) => f.fix && f.confidence === "high").map((f) => f.id);
    await expect(svc.cleanApply([])).rejects.toThrow(/Choose at least one/);
    const result = await svc.cleanApply(ids);
    expect(result.status).toBe("merged");
    expect(events.some((e) => e.type === "clean" && e.phase === "check-done")).toBe(true);
    expect((await svc.timeline())[0]!.title).toMatch(/^Cleanup:/);
    const after = await svc.cleanScan();
    expect(after.findings.some((f) => ids.includes(f.id))).toBe(false);
    expect(after.findings.some((f) => f.id === env.id)).toBe(false);
  });

  it("provisions through cards in the step stack, wires env without showing values, and runs a Ship check", async () => {
    const calls: string[] = [];
    const fetch = async (url: string, init: { method?: string; body?: string } = {}) => {
      calls.push(`${init.method ?? "GET"} ${url}`);
      const body = (b: unknown, status = 200) => ({ ok: true, status, json: async () => b, text: async () => JSON.stringify(b) });
      if (url.endsWith("/users/me")) return body({ id: "u", email: "dev@example.com" });
      if (url.endsWith("/v2/projects")) return body({ project: { id: "p1", name: "app", region_id: "aws-ap-southeast-1" }, connection_uris: [{ connection_uri: "postgresql://u:topsecretvalue@h/db" }] }, 201);
      if (url.includes("/projects/p1")) return body({ project: { compute_time_seconds: 3600 } });
      return { ok: false, status: 404, json: async () => ({}), text: async () => "{}" };
    };
    const root = repo({ "README.md": "x\n", "db.ts": "export const url = process.env.DATABASE_URL;\n" });
    const dataDir = mkdtempSync(path.join(tmpdir(), "wb-data-"));
    const events: UiEvent[] = [];
    const keys = await openKeyStore({ dir: dataDir, forceFile: true });
    const svc = new WorkbenchService({ dataDir, keys, emit: (e) => events.push(e), fetch });
    await svc.openProject(root);
    const status = await svc.connectAccount("neon", "neon-token");
    expect(status.providers.find((p) => p.info.id === "neon")).toMatchObject({ connected: true, account: "dev@example.com" });
    expect(status.plans.map((p) => p.id)).toEqual(["github:create-repo", "neon:create-database"]);

    const running = svc.provision(["neon:create-database"]);
    const waitFor = async (pred: (e: UiEvent) => boolean) => {
      for (let i = 0; i < 500; i++) {
        const hit = events.find(pred);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error("timed out");
    };
    const card = (await waitFor((e) => e.type === "card")) as Extract<UiEvent, { type: "card" }>;
    expect(card.card).toMatchObject({ tool: "Provision", risk: "high" });
    await expect(svc.startSession({ task: "x", agent: "fake", mode: "pair", budgetUsd: 1 })).rejects.toThrow(/infra step/);
    expect(await svc.answerCard(card.card.id, { kind: "accept" })).toBe(true);
    const after = await running;
    expect(events.some((e) => e.type === "decided" && e.card.id === card.card.id && e.card.status === "accepted")).toBe(true);
    expect(after.env).toEqual([{ key: "DATABASE_URL", local: true, host: null }]);
    expect(after.resources.map((r) => r.provider)).toEqual(["neon"]);
    expect(JSON.stringify(events)).not.toContain("topsecretvalue");
    expect(readFileSync(path.join(root, ".env"), "utf8")).toContain("topsecretvalue");
    expect((await svc.meters())[0]).toMatchObject({ label: "Neon compute", used: 1 });

    const report = await svc.shipCheck(true);
    expect(report.items.find((i) => i.id === "secrets")!.status).toBe("pass");
    expect(events.filter((e) => e.type === "ship")).toHaveLength(report.items.length);
    await expect(svc.connectAccount("auth" as never, "x")).rejects.toThrow(/Unknown account/);
  });

  it("runs the Idea Room to a saved brief, draws planned boxes, ticks a step off, and recaps without leaking the answer key", async () => {
    const brief = {
      title: "Clinic queue",
      forWho: "small clinics",
      problem: "Patients wait without knowing their turn.",
      firstSlice: { summary: "Add a patient; they see their place.", steps: [
        { title: "Edit the readme", prompt: "edit readme", minutes: 30, must: true },
        { title: "SMS when it is your turn", prompt: "Send an SMS.", minutes: 600, must: false },
      ] },
      outOfScope: ["Payments"],
      killQuestions: ["Will receptionists use it?"],
      stack: { language: "javascript", framework: "express", data: null, ai: null, host: "render" },
      map: { pages: ["/queue"], api: ["POST /api/queue"], data: ["queue"], ai: [], services: [] },
    };
    const model = scriptedModel([
      { candidates: [{ title: "Clinic queue", pitch: "Live queue.", forWho: "small clinics", value: 5, effort: 2, why: "Daily pain.", risk: "Adoption" }] },
      brief,
      { questions: [{ concept: "new file", question: "What does new.ts export?", choices: ["n = 1", "nothing"], answer: 0, explain: "It exports n.", file: "new.ts" }] },
    ]);
    const root = repo({ "README.md": "hello\n", ".gitignore": ".env\n" });
    const dataDir = mkdtempSync(path.join(tmpdir(), "wb-data-"));
    const events: UiEvent[] = [];
    const keys = await openKeyStore({ dir: dataDir, forceFile: true });
    const svc = new WorkbenchService({ dataDir, keys, emit: (e) => events.push(e), agents: () => [fakeAgent()], model: () => model });
    const waitFor = async (pred: (e: UiEvent) => boolean) => {
      for (let i = 0; i < 1500; i++) {
        const hit = events.find(pred);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error("timed out");
    };
    await svc.openProject(root);

    let room = await svc.ideaCompare({ profile: { hours: 4, skills: "JS", stack: "javascript" }, ideas: ["clinic queue"], existing: false });
    expect(room.candidates[0]).toMatchObject({ id: "a", value: 5 });
    room = await svc.ideaRescore("a", { effort: 3 });
    expect(room.candidates[0]).toMatchObject({ effort: 3, scoredBy: "you" });
    room = await svc.ideaPick("a");
    expect(room.brief!.title).toBe("Clinic queue");
    await svc.ideaEditBrief({ title: "Clinic queue v1", createdAt: "x" } as never);
    // The room survives a restart.
    const again = new WorkbenchService({ dataDir, keys, emit: () => {} });
    expect((await again.idea())!.brief!.title).toBe("Clinic queue v1");

    const saving = svc.ideaSave();
    const card = (await waitFor((e) => e.type === "card")) as Extract<UiEvent, { type: "card" }>;
    expect(card.card.files).toContain("BRIEF.md");
    await svc.answerCard(card.card.id, { kind: "accept" });
    expect((await saving).ok).toBe(true);
    expect(readFileSync(path.join(root, "BRIEF.md"), "utf8")).toContain("# Clinic queue v1");
    expect((await svc.idea())!.phase).toBe("saved");
    const planned = (await svc.map()).boxes.filter((b) => b.planned).map((b) => b.label);
    expect(planned).toEqual(expect.arrayContaining(["/queue", "POST /api/queue", "queue"]));

    // A sprint with too little time suggests cutting the nice-to-have.
    let sprint = await svc.sprintStart(new Date(Date.now() + 3 * 3600_000).toISOString(), { questions: true, keepWarm: false });
    expect(sprint.cut!.drop.map((d) => d.title)).toEqual(["SMS when it is your turn"]);
    sprint = await svc.sprintCut(["SMS when it is your turn"]);
    expect(sprint.cut!.drop).toEqual([]);
    expect((await svc.brief())!.outOfScope).toContain("SMS when it is your turn (cut in Sprint mode)");

    // Working on the step through a session ticks it off.
    await svc.startSession({ task: "edit readme", agent: "fake", mode: "pair", budgetUsd: 1, step: "Edit the readme" });
    const answered = new Set<string>([card.card.id]);
    for (let i = 0; i < 1500 && !events.some((e) => e.type === "done"); i++) {
      const open = events.find((e): e is Extract<UiEvent, { type: "card" }> => e.type === "card" && !answered.has(e.card.id));
      if (open) {
        answered.add(open.card.id);
        await svc.answerCard(open.card.id, { kind: "accept" });
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    await waitFor((e) => e.type === "done");
    await new Promise((r) => setTimeout(r, 100));
    expect((await svc.brief())!.firstSlice.steps[0]!.done).toBe(true);

    const recap = await svc.recap();
    expect(recap.questions).toHaveLength(1);
    expect(recap.questions[0]).toMatchObject({ answer: -1, explain: "" });
    const [r] = await svc.recapAnswer([{ id: recap.questions[0]!.id, choice: 0 }]);
    expect(r).toMatchObject({ outcome: "correct", explain: "It exports n." });
    expect((await svc.recapSave()).ok).toBe(true);
    expect(readFileSync(path.join(root, "NOTES.md"), "utf8")).toContain("new file");
    await svc.sprintStop();
    svc.dispose();
  });

  it("chooses the host until one is linked, and starts a new project from a brief", async () => {
    const { root, svc, dataDir } = await setup({ "README.md": "x\n", "package.json": JSON.stringify({ name: "a", scripts: { start: "node index.js" }, dependencies: { express: "4" } }), "index.js": "require('express')().listen(process.env.PORT);\n" });
    await svc.openProject(root);
    expect((await svc.infraStatus()).host).toBe("render");
    const s = await svc.setHost("vercel");
    expect(s).toMatchObject({ host: "vercel", hostChosen: true });
    await expect(svc.setHost("fly" as never)).rejects.toThrow(/Unknown host/);

    await svc.ideaCompare({ profile: { hours: 2, skills: "", stack: "python" }, ideas: ["hostel expense splitter"], existing: false });
    await svc.ideaPick("a");
    expect(svc.suggestedProjectName()).toMatch(/^[a-z0-9-]+$/);
    const dir = path.join(dataDir, "fresh-project");
    await expect(svc.ideaNewProject("relative/path")).rejects.toThrow(/Choose a folder/);
    const p = await svc.ideaNewProject(dir);
    expect(realpathSync.native(p.root)).toBe(realpathSync.native(dir));
    expect(readFileSync(path.join(dir, "BRIEF.md"), "utf8")).toContain("hostel expense splitter");
  });

  it("checks the toolchain, runs a fix only through an accepted card, and refuses sessions without git", async () => {
    const root = repo({ "README.md": "x\n", "package.json": JSON.stringify({ dependencies: { express: "4" } }) });
    const dataDir = mkdtempSync(path.join(tmpdir(), "wb-data-"));
    const events: UiEvent[] = [];
    const keys = await openKeyStore({ dir: dataDir, forceFile: true });
    const ran: string[] = [];
    let hasGit = true;
    const svc = new WorkbenchService({
      dataDir,
      keys,
      emit: (e) => events.push(e),
      agents: () => [fakeAgent()],
      doctor: {
        platform: "linux",
        find: (bin) => (bin === "git" ? (hasGit ? "/usr/bin/git" : null) : bin === "node" ? "/usr/bin/node" : null),
        run: async (bin, args) => ({ code: 0, stdout: bin === "git" && args[0] === "--version" ? "git version 2.47.0" : bin === "node" ? "v22.1.0" : "x", stderr: "" }),
      },
      doctorRun: async (bin, args) => (ran.push([bin, ...args].join(" ")), { code: 0, stdout: "added 1 package", stderr: "" }),
    });
    await svc.openProject(root);
    const report = await svc.doctor();
    expect(report.items.find((i) => i.id === "js-deps")).toMatchObject({ status: "fail", fix: { commands: [["npm", "install"]] } });

    const fixing = svc.doctorFix("js-deps");
    let card: Extract<UiEvent, { type: "card" }> | undefined;
    for (let i = 0; i < 300 && !card; i++) {
      card = events.find((e): e is Extract<UiEvent, { type: "card" }> => e.type === "card");
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(card!.card).toMatchObject({ tool: "Setup", risk: "high" });
    expect(ran).toEqual([]);
    await svc.answerCard(card!.card.id, { kind: "accept" });
    expect((await fixing).ok).toBe(true);
    expect(ran).toEqual(["npm install"]);

    hasGit = false;
    await svc.doctor(true);
    await expect(svc.startSession({ task: "x", agent: "fake", mode: "pair", budgetUsd: 1 })).rejects.toThrow(/Fix the setup first: git is not installed/);
  });

  it("gives diagnostics for a bug report with no paths or keys", async () => {
    const { root, svc } = await setup();
    await svc.setKey("sk-ant-api03-" + "D".repeat(60));
    await svc.openProject(root);
    const d = await svc.diagnostics();
    expect(d).toMatch(/^Workbench .* on /);
    expect(d).toContain("Project open: yes");
    expect(d).not.toContain(root);
    expect(d).not.toContain(tmpdir());
    expect(d).not.toContain("DDDDDDDD");
    expect((await svc.account.status()).state).toBe("unavailable");
  });
});

