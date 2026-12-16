import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { OwnerStore, listCheckpoints, rollback } from "@workbench/core";
import { applyFixes, commentedBlocks, detectChecks, IgnoreStore, quarantine, removeDependency, scan, type Finding } from "../src/index.ts";
import { pyBlock } from "../src/analyzers/python.ts";

const FIXTURES = path.resolve(import.meta.dirname, "../../../fixtures");
const hasPyTools = spawnSync("uvx", ["--version"]).status === 0;

function repoFrom(fixture: string): { dir: string; git: (...a: string[]) => string } {
  const dir = mkdtempSync(path.join(tmpdir(), "wb-clean-"));
  cpSync(path.join(FIXTURES, fixture), dir, { recursive: true });
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, stdio: "pipe" }).toString();
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  return { dir, git };
}

const byKind = (fs: Finding[], kind: Finding["kind"]) => fs.filter((f) => f.kind === kind);

describe("scan: JavaScript", () => {
  it("finds the junk in a messy JS repo, one finding per problem", async () => {
    const { dir, git } = repoFrom("messy-js");
    // A file the Workbench agent created in an earlier step and then abandoned.
    writeFileSync(path.join(dir, "src/lib/format-helper.js"), "export const pad = (s) => ` ${s} `;\n");
    git("add", "-A");
    git("commit", "-q", "-m", "Add helper\n\nWorkbench-Step: s1");

    const r = await scan(dir);
    expect(r.skipped).toEqual([]);
    const files = (k: Finding["kind"]) => byKind(r.findings, k).map((f) => f.file);
    expect(files("ai-leftover").sort()).toEqual(["src/lib/format-helper.js", "src/lib/math_old.js"]);
    expect(byKind(r.findings, "ai-leftover").find((f) => f.file === "src/lib/format-helper.js")?.agentMade).toBe(true);
    expect(files("unused-file")).toEqual(["src/lib/summary.js"]);
    // The copy of report.js is folded into the unused-file finding, not raised twice.
    expect(byKind(r.findings, "duplicate")).toEqual([]);
    expect(byKind(r.findings, "unused-file")[0]!.evidence).toContain("copy of code in src/lib/report.js");
    expect(byKind(r.findings, "unused-dependency").map((f) => f.title)).toEqual(["dayjs is installed but never imported"]);
    expect(byKind(r.findings, "unused-export").map((f) => f.fix?.type)).toEqual(["unexport"]);
    expect(files("debug-print")).toEqual(["src/lib/math.js"]);
    expect(files("commented-code")).toEqual(["src/lib/report.js"]);
    expect(byKind(r.findings, "stub")).toHaveLength(1);
    expect(byKind(r.findings, "unused-env").map((f) => f.title)).toEqual(["OLD_TOKEN is in .env.example but no code reads it"]);
    expect(r.junkCount).toBe(r.findings.filter((f) => f.confidence !== "low").length);
  });

  it("keeps ids stable when unrelated lines move", async () => {
    const { dir, git } = repoFrom("messy-js");
    const before = await scan(dir, { tools: { knip: false, jscpd: false } });
    const p = path.join(dir, "src/lib/math.js");
    writeFileSync(p, "// math helpers\n\n" + readFileSync(p, "utf8"));
    git("commit", "-qam", "comment");
    const after = await scan(dir, { tools: { knip: false, jscpd: false } });
    const debug = (r: typeof before) => byKind(r.findings, "debug-print")[0]!;
    expect(debug(after).line).toBe(debug(before).line! + 2);
    expect(debug(after).id).toBe(debug(before).id);
  });

  it("does not raise a rejected finding again, and marks owned files", async () => {
    const { dir } = repoFrom("messy-js");
    const first = await scan(dir, { tools: { knip: false, jscpd: false } });
    const env = byKind(first.findings, "unused-env")[0]!;
    new IgnoreStore(dir).add(env.id, env.title);
    new OwnerStore(dir).set("src/lib/math.js", true);
    const second = await scan(dir, { tools: { knip: false, jscpd: false } });
    expect(second.findings.find((f) => f.id === env.id)).toBeUndefined();
    expect(byKind(second.findings, "debug-print")[0]!.owned).toBe(true);
    expect(second.junkCount).toBe(first.junkCount - 1);
    const all = await scan(dir, { tools: { knip: false, jscpd: false }, includeIgnored: true });
    expect(all.findings.find((f) => f.id === env.id)).toBeDefined();
  });
});

describe.skipIf(!hasPyTools)("scan: Python", () => {
  it("finds the junk in a messy Python repo", async () => {
    const { dir } = repoFrom("messy-py");
    const r = await scan(dir);
    expect(r.skipped).toEqual([]);
    expect(byKind(r.findings, "ai-leftover").map((f) => f.file)).toEqual(["app/utils_v2.py"]);
    expect(byKind(r.findings, "unused-dependency").map((f) => f.title)).toEqual(["rich is declared but never imported"]);
    expect(byKind(r.findings, "missing-dependency").map((f) => f.title)).toEqual(["yaml is imported but not declared"]);
    expect(byKind(r.findings, "debug-print").map((f) => f.file)).toEqual(["app/main.py"]);
    expect(byKind(r.findings, "commented-code").map((f) => f.file)).toEqual(["app/utils.py"]);
    const unused = byKind(r.findings, "unused-code").map((f) => f.title);
    expect(unused).toContain("function old_helper is never used");
    // Nothing inside the file that is going away is reported separately.
    expect(r.findings.filter((f) => f.file === "app/utils_v2.py")).toHaveLength(1);
  });
});

describe("fixes", () => {
  it("applies fixes bottom-up and skips anything that changed since the scan", () => {
    const { dir } = repoFrom("messy-js");
    const f = (id: string, fix: Finding["fix"]): Finding => ({ id, kind: "debug-print", title: id, evidence: "", confidence: "high", source: "workbench", fix });
    const r = applyFixes(dir, [
      f("debug", { type: "remove-lines", path: "src/lib/math.js", start: 2, end: 2, expect: '  console.log("DEBUG add", a, b);' }),
      f("unexport", { type: "unexport", path: "src/lib/math.js", line: 6, expect: "export function sub(a, b) {" }),
      f("stale", { type: "remove-lines", path: "src/index.js", start: 1, end: 1, expect: "something else" }),
      f("escape", { type: "delete-file", path: "../outside.js" }),
      f("old", { type: "delete-file", path: "src/lib/math_old.js" }),
      f("inside-deleted", { type: "remove-lines", path: "src/lib/math_old.js", start: 1, end: 1, expect: "x" }),
      f("block", { type: "remove-lines", path: "src/lib/report.js", start: 13, end: 17, expect: readFileSync(path.join(dir, "src/lib/report.js"), "utf8").split("\n").slice(12, 17).join("\n") }),
    ]);
    expect(r.applied.map((x) => x.id).sort()).toEqual(["block", "debug", "old", "unexport"]);
    expect(r.skipped.map((x) => x.finding.id).sort()).toEqual(["escape", "inside-deleted", "stale"]);
    expect(readFileSync(path.join(dir, "src/lib/math.js"), "utf8")).toBe("export function add(a, b) {\n  return a + b;\n}\n\nfunction sub(a, b) {\n  return a - b;\n}\n");
    expect(readFileSync(path.join(dir, "src/lib/report.js"), "utf8").endsWith('join("\\n");\n}\n')).toBe(true);
    expect(existsSync(path.join(dir, "src/lib/math_old.js"))).toBe(false);
  });

  it("removes packages without reformatting the manifest", () => {
    expect(removeDependency("package.json", '{\n  "scripts": { "a": "b" },\n  "dependencies": { "dayjs": "^1" }\n}\n', "dayjs")).toBe('{\n  "scripts": { "a": "b" },\n  "dependencies": {}\n}\n');
    expect(removeDependency("package.json", '{\n  "dependencies": {\n    "a": "1",\n    "dayjs": "2",\n    "c": "3"\n  }\n}\n', "dayjs")).toBe('{\n  "dependencies": {\n    "a": "1",\n    "c": "3"\n  }\n}\n');
    expect(removeDependency("package.json", '{\n  "devDependencies": {\n    "x": "1",\n    "dayjs": "2"\n  }\n}\n', "dayjs")).toBe('{\n  "devDependencies": {\n    "x": "1"\n  }\n}\n');
    expect(removeDependency("package.json", '{"dependencies":{"a":"1"}}', "dayjs")).toBeNull();
    expect(removeDependency("pyproject.toml", '[project]\ndependencies = ["requests", "rich"]\n', "rich")).toBe('[project]\ndependencies = ["requests"]\n');
    expect(removeDependency("pyproject.toml", '[project]\ndependencies = [\n  "Rich>=13",\n  "requests",\n]\n', "rich")).toBe('[project]\ndependencies = [\n  "requests",\n]\n');
    expect(removeDependency("pyproject.toml", '[tool.poetry.dependencies]\npython = "^3.11"\nrich = "^13"\n', "rich")).toBe('[tool.poetry.dependencies]\npython = "^3.11"\n');
    expect(removeDependency("requirements.txt", "requests==2\nrich>=13  # ui\n", "rich")).toBe("requests==2\n");
  });

  it("finds commented-out code but not prose or file headers", () => {
    const js = ["// Licence header", "// line two", "// line three", "const a = 1;", "// This explains why", "// the next call", "// needs a retry.", "a();", "// const old = 2;", "// if (old) {", "//   run(old);", "// }"];
    expect(commentedBlocks(js, false)).toEqual([{ start: 9, end: 12 }]);
    const py = ["x = 1", "def f():", "    return 1", "", "y = 2"];
    expect(pyBlock(py, 2)).toEqual({ start: 2, end: 3 });
    expect(pyBlock(py, 1)).toBeNull();
  });
});

describe("quarantine", () => {
  it("applies chosen fixes on a branch, runs the project's checks and merges only when green", async () => {
    const { dir, git } = repoFrom("messy-js");
    expect(detectChecks(dir).map((c) => c.name)).toEqual(["test", "build"]);
    const r = await scan(dir, { tools: { jscpd: false } });
    const chosen = r.findings.filter((f) => f.fix && f.confidence === "high");
    const events: string[] = [];
    const q = await quarantine(dir, chosen, { onEvent: (e) => events.push(e.type) });
    expect(q.status).toBe("merged");
    expect(q.checks.every((c) => c.ok)).toBe(true);
    expect(events).toContain("check-done");
    expect(existsSync(path.join(dir, "src/lib/math_old.js"))).toBe(false);
    expect(git("status", "--porcelain")).toBe("");
    expect(git("branch", "--list", "workbench/*")).toBe("");
    // One checkpoint, undoable like any step.
    const [cp] = await listCheckpoints(dir);
    expect(cp!.title).toMatch(/^Cleanup: \d+ fixes$/);
    await rollback(dir, cp!.sha);
    expect(existsSync(path.join(dir, "src/lib/math_old.js"))).toBe(true);
  });

  it("keeps the tree untouched and the attempt on a branch when tests fail", async () => {
    const { dir, git } = repoFrom("messy-js");
    // Deleting the file the tests import must be caught by the tests, not merged.
    const bad: Finding = { id: "x", kind: "unused-file", title: "report.js", evidence: "", confidence: "high", source: "knip", fix: { type: "delete-file", path: "src/lib/report.js" } };
    const headBefore = git("rev-parse", "HEAD");
    const q = await quarantine(dir, [bad]);
    expect(q.status).toBe("failed");
    expect(q.checks.find((c) => c.name === "test")?.ok).toBe(false);
    expect(q.checks.find((c) => c.name === "test")?.failedBefore).toBeUndefined();
    expect(git("rev-parse", "HEAD")).toBe(headBefore);
    expect(existsSync(path.join(dir, "src/lib/report.js"))).toBe(true);
    expect(git("branch", "--list", q.branch).trim()).toBe(q.branch);
  });

  it("does not block on a check that was already failing", async () => {
    const { dir } = repoFrom("messy-js");
    const r = await scan(dir, { tools: { knip: false, jscpd: false } });
    const q = await quarantine(dir, byKind(r.findings, "debug-print"), {
      checks: [{ name: "lint", bin: process.execPath, args: ["-e", "process.exit(1)"] }],
    });
    expect(q.status).toBe("merged");
    expect(q.checks[0]!.failedBefore).toBe(true);
  });

  it("refuses to start on uncommitted changes", async () => {
    const { dir } = repoFrom("messy-js");
    writeFileSync(path.join(dir, "wip.js"), "1\n");
    await expect(quarantine(dir, [])).rejects.toThrow(/Commit or stash/);
  });

  it.skipIf(!hasPyTools)("cleans a Python project and runs its tests", async () => {
    const { dir } = repoFrom("messy-py");
    expect(detectChecks(dir).map((c) => c.name)).toEqual(["compile", "unittest"]);
    const r = await scan(dir);
    const q = await quarantine(dir, r.findings.filter((f) => f.fix && f.confidence === "high"));
    expect(q.status).toBe("merged");
    expect(readFileSync(path.join(dir, "pyproject.toml"), "utf8")).toContain('dependencies = ["requests"]');
    expect(existsSync(path.join(dir, "app/utils_v2.py"))).toBe(false);
  });
});
describe("running JS tools inside the desktop app", () => {
  it("runs Electron as plain Node, so developers need no Node install for Cleanup", async () => {
    const { nodeRunner } = await import("../src/run.ts");
    expect(nodeRunner({ PATH: "/bin" }, { ...process.versions, electron: "45.7.0" } as NodeJS.ProcessVersions).env).toMatchObject({ ELECTRON_RUN_AS_NODE: "1", PATH: "/bin" });
    expect(nodeRunner({ PATH: "/bin" }, { node: "22.0.0" } as NodeJS.ProcessVersions).env.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });
});
