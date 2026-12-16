import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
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
});
