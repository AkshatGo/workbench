import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CliAgentAdapter, customPreset, openKeyStore } from "@workbench/core";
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
});
