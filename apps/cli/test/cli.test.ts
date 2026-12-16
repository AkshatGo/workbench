import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const BIN = path.resolve(import.meta.dirname, "../bin/wb.mjs");
const FIX = path.resolve(import.meta.dirname, "../../../fixtures");
const home = mkdtempSync(path.join(tmpdir(), "wb-home-"));
const wb = (args: string[], opts: { cwd?: string; input?: string } = {}) =>
  spawnSync(process.execPath, [BIN, ...args], { cwd: opts.cwd, input: opts.input, encoding: "utf8", env: { ...process.env, NO_COLOR: "1", WORKBENCH_HOME: home, ANTHROPIC_API_KEY: "" } });

function repo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "wb-cli-"));
  const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir });
  writeFileSync(path.join(dir, "README.md"), "original\n");
  g("init", "-q");
  g("add", "-A");
  g("commit", "-q", "-m", "init");
  return dir;
}

describe("wb CLI", () => {
  it("prints a Build Map as JSON", () => {
    const r = wb(["map", path.join(FIX, "fastapi-rag"), "--json"]);
    expect(r.status).toBe(0);
    const map = JSON.parse(r.stdout);
    expect(map.boxes.map((b: { label: string }) => b.label)).toContain("POST /ask");
  });

  it("explains gate decisions", () => {
    expect(wb(["check", "cat", ".env"]).stdout).toMatch(/^deny/);
    expect(wb(["check", "git", "status"]).stdout).toMatch(/^allow/);
  });

  it("answers Claude Code and Gemini hooks, failing closed on bad input", () => {
    const deny = wb(["hook", "claude"], { input: JSON.stringify({ tool_name: "Read", tool_input: { file_path: "/x/.env" }, cwd: "/x" }) });
    expect(JSON.parse(deny.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
    const allow = wb(["hook", "gemini"], { input: JSON.stringify({ tool_name: "read_file", tool_input: { absolute_path: "/tmp/a.ts" }, cwd: "/tmp" }) });
    expect(JSON.parse(allow.stdout).decision).toBe("allow");
    expect(wb(["hook", "claude"], { input: "not json" }).status).toBe(2);
  });

  it("lists agents, including custom ones from config", () => {
    writeFileSync(path.join(home, "config.json"), JSON.stringify({ agents: { mine: "my-agent {task}" } }));
    const out = wb(["agents"]).stdout;
    for (const id of ["claude-sdk", "claude-code", "codex", "gemini", "aider", "opencode", "mine"]) expect(out).toContain(id);
  });

  it("runs a custom agent, rejects its steps when nobody can review, and leaves the project untouched", () => {
    const dir = repo();
    const script = path.join(mkdtempSync(path.join(tmpdir(), "wb-ag-")), "a.mjs");
    writeFileSync(script, `import { writeFileSync } from "node:fs"; writeFileSync("README.md", "changed\\n");`);
    writeFileSync(path.join(home, "config.json"), JSON.stringify({ agents: { fake: `"${process.execPath}" "${script}" {task}` } }));
    const r = wb(["run", "-a", "fake", "-C", dir, "change", "readme"]);
    expect(r.stdout).toContain("Change README.md");
    expect(r.stdout).toContain("rejected");
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" })).toBe("");
  });

  it("refuses to run outside a git repository", () => {
    const r = wb(["log", "-C", mkdtempSync(path.join(tmpdir(), "wb-nogit-"))]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("not a git repository");
  });

  it("cleans junk: lists findings, ignores one, then fixes the safe ones behind the project's tests", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "wb-clean-"));
    cpSync(path.join(FIX, "messy-js"), dir, { recursive: true });
    const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8" });
    g("init", "-q");
    g("add", "-A");
    g("commit", "-q", "-m", "init");
    const list = JSON.parse(wb(["clean", "-C", dir, "--json"]).stdout) as { findings: { id: string; kind: string; file?: string }[]; junkCount: number };
    expect(list.junkCount).toBeGreaterThan(5);
    const old = list.findings.find((f) => f.file === "src/lib/math_old.js")!;
    expect(wb(["clean", "-C", dir, "--ignore", old.id.slice(0, 7)]).stdout).toContain("ignored");
    const r = wb(["clean", "-C", dir, "--fix-safe"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("merged");
    expect(existsSync(path.join(dir, "src/lib/math_old.js"))).toBe(true); // ignored, so kept
    expect(existsSync(path.join(dir, "src/lib/summary.js"))).toBe(false);
    expect(g("log", "-1", "--format=%s")).toMatch(/^Cleanup: \d+ fixes/);
  });

  it("shows infra status, runs a quick ship check, lints design and lists themes, all offline", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "wb-ship-"));
    cpSync(path.join(FIX, "next-rag"), dir, { recursive: true });
    const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8" });
    g("init", "-q");
    g("add", "-A");
    g("commit", "-q", "-m", "init");
    const infra = wb(["infra", "-C", dir]).stdout;
    expect(infra).toContain("wb connect neon");
    expect(infra).toContain("neon:create-database");
    expect(infra).toMatch(/DATABASE_URL\s+local missing/);
    const ship = wb(["ship", "--quick", "-C", dir]);
    expect(ship.stdout).toContain("✓ No secrets in git");
    expect(ship.stdout).toContain("! Env vars set everywhere");
    expect(wb(["design", "-C", dir]).stdout).toContain("No design problems found.");
    expect(wb(["theme", "list"]).stdout).toMatch(/drafting[\s\S]*ledger[\s\S]*signal/);
  });

  it("runs the Idea Room without a key, starts a project from the brief, then sprints, recaps and picks a host", () => {
    const parent = mkdtempSync(path.join(tmpdir(), "wb-idea-"));
    const dir = path.join(parent, "hostel-split");
    const idea = wb(["idea", "Expense splitter for hostel rooms", "--no-ai", "--hours", "5", "--skills", "Python", "--stack", "py", "--pick", "a", "--new", dir]);
    expect(idea.status).toBe(0);
    expect(idea.stdout).toContain("# Expense splitter for hostel rooms");
    expect(idea.stdout).toContain("Python, FastAPI, deployed on Render.");
    expect(existsSync(path.join(dir, "BRIEF.md"))).toBe(true);
    expect(wb(["idea", "x", "--no-ai", "--hours", "1", "--stack", "js"]).stdout).toContain("No pick, no brief");

    expect(wb(["sprint", "start", "--until", "3h", "-C", dir]).stdout).toMatch(/Sprint on until .*Questions off, keep-warm on/);
    const status = wb(["sprint", "-C", dir]).stdout;
    expect(status).toMatch(/Sprint 2 h 5\d min left|Sprint 3 h 00 min left/);
    expect(status).toContain("keep  Scaffold the app");

    expect(wb(["host", "-C", dir]).stdout).toContain("Render");
    expect(wb(["host", "vercel", "-C", dir]).stdout).toContain("deploys to Vercel");

    writeFileSync(path.join(dir, "main.py"), "from fastapi import FastAPI\napp = FastAPI()\n\n@app.get('/health')\ndef health():\n    return {'ok': True}\n");
    execFileSync("git", ["add", "main.py"], { cwd: dir });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "Add health"], { cwd: dir });
    const recap = wb(["recap", "--since", "HEAD~1", "--save", "-C", dir]);
    expect(recap.status).toBe(0);
    expect(recap.stdout).toContain("+ api       GET /health");
    expect(recap.stdout).toContain("Questions are off");
    expect(recap.stdout).toContain("Added to NOTES.md");
  });
});
