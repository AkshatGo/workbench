import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { applyDoctorFix, doctor, type DoctorDeps } from "../src/doctor.ts";
import { findOnPath, isStoreStub, runCommand, type RunOutput } from "../src/proc.ts";
import { ScriptedApprover } from "./helpers.ts";

function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "wb-doc-"));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), body);
  }
  return dir;
}

/** A machine described by which programs exist and what they print. */
function machine(platform: NodeJS.Platform, tools: Record<string, string>, outputs: Record<string, Partial<RunOutput>> = {}): Partial<DoctorDeps> {
  return {
    platform,
    home: "/home/dev",
    find: (bin) => tools[bin] ?? null,
    run: async (bin, args) => {
      const key = [path.basename(bin), ...args].join(" ");
      const o = outputs[key];
      if (o) return { code: 0, stdout: "", stderr: "", ...o };
      if (key === "git --version") return { code: 0, stdout: "git version 2.47.1\n", stderr: "" };
      if (key === "git config user.email") return { code: 0, stdout: "dev@example.com\n", stderr: "" };
      if (key === "git config user.name") return { code: 0, stdout: "Dev\n", stderr: "" };
      if (key === "node --version") return { code: 0, stdout: "v22.12.0\n", stderr: "" };
      return { code: 1, stdout: "", stderr: "" };
    },
  };
}

describe("starting programs on every OS", () => {
  it("finds Windows .cmd shims through PATHEXT, and POSIX programs on PATH", () => {
    const files = new Set(["C:\\Users\\dev\\AppData\\Roaming\\npm\\codex.cmd", "C:\\Program Files\\Git\\cmd\\git.exe"]);
    const env = { Path: '"C:\\Program Files\\Git\\cmd";C:\\Users\\dev\\AppData\\Roaming\\npm', PATHEXT: ".COM;.EXE;.BAT;.CMD" };
    const win = { env, platform: "win32" as const, isFile: (p: string) => files.has(p) };
    expect(findOnPath("codex", win)).toBe("C:\\Users\\dev\\AppData\\Roaming\\npm\\codex.cmd");
    expect(findOnPath("git", win)).toBe("C:\\Program Files\\Git\\cmd\\git.exe");
    expect(findOnPath("gemini", win)).toBeNull();
    const posix = { env: { PATH: "/usr/local/bin:/usr/bin" }, platform: "linux" as const, isFile: (p: string) => p === "/usr/bin/git" };
    expect(findOnPath("git", posix)).toBe("/usr/bin/git");
    expect(findOnPath("uv", posix)).toBeNull();
  });

  it("spots the Microsoft Store python shortcut", () => {
    expect(isStoreStub("C:\\Users\\dev\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe")).toBe(true);
    expect(isStoreStub("C:\\Users\\dev\\.venv\\Scripts\\python.exe")).toBe(false);
    expect(isStoreStub(null)).toBe(false);
  });

  it("passes arguments through untouched, shell characters included", async () => {
    const dir = folder({ "echo.cjs": "process.stdout.write(JSON.stringify(process.argv.slice(2)));" });
    const args = ["fix \"a & b\"", "x | y", "$(whoami)", "%PATH%", "100%", "^caret"];
    const r = await runCommand(process.execPath, [path.join(dir, "echo.cjs"), ...args]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual(args);
    expect((await runCommand("definitely-not-a-real-program-wb", [])).missing).toBe(true);
  });

  it.runIf(process.platform === "win32")("runs a .cmd shim, as npm installs agent CLIs on Windows, with the same arguments", async () => {
    const dir = folder({ "echo.cjs": "process.stdout.write(JSON.stringify(process.argv.slice(2)));" });
    writeFileSync(path.join(dir, "wbecho.cmd"), `@"${process.execPath}" "%~dp0\\echo.cjs" %*\r\n`);
    const args = ["fix \"a & b\"", "x | y", "100%"];
    const r = await runCommand("wbecho", args, { env: { ...process.env, Path: `${dir};${process.env.Path ?? process.env.PATH}` } });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual(args);
  });
});

describe("toolchain doctor", () => {
  it("on Windows, offers winget installs for uv, flags the Store python, long paths and an awkward folder", async () => {
    const root = folder({ "requirements.txt": "fastapi\n", ".python-version": "3.12\n" });
    const report = await doctor(root, machine("win32", { git: "C:\\git.exe", winget: "C:\\winget.exe", python: "C:\\Users\\dev\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe" }));
    const by = Object.fromEntries(report.items.map((i) => [i.id, i]));
    expect(by.uv).toMatchObject({ status: "fail", fix: { kind: "command", commands: [["winget", "install", "--id", "astral-sh.uv", "-e", "--accept-source-agreements", "--accept-package-agreements"]] } });
    expect(by["python-env"]!.status).toBe("fail");
    expect(by["python-env"]!.detail).toMatch(/Microsoft Store/);
    // Without uv, the env fix is to install uv first.
    expect(by["python-env"]!.fix).toMatchObject({ kind: "command", title: "Install uv" });
    expect(by["git-longpaths"]).toMatchObject({ status: "warn", fix: { commands: [["git", "config", "--global", "core.longpaths", "true"]] } });
    expect(by.node).toBeUndefined(); // a Python-only project does not need Node
    expect(report).toMatchObject({ ok: false, blocked: false });

    const odd = await doctor("C:\\Users\\dev\\OneDrive - College\\my app", machine("win32", { git: "g", uv: "u" }));
    expect(odd.items.find((i) => i.id === "folder")!.detail).toMatch(/spaces.*OneDrive/);
  });

  it("with uv present, creates .venv with the pinned Python and installs requirements", async () => {
    const root = folder({ "requirements.txt": "fastapi\n", "pyproject.toml": "[tool.ruff]\nline-length = 100\n", ".python-version": "3.12\n" });
    const report = await doctor(root, machine("linux", { git: "/usr/bin/git", uv: "/usr/bin/uv" }));
    expect(report.items.find((i) => i.id === "python-env")!.fix).toMatchObject({ cwd: "project", commands: [["uv", "venv", "--python", "3.12"], ["uv", "pip", "install", "-r", "requirements.txt"]] });
    const uvProject = folder({ "pyproject.toml": '[project]\nname = "a"\nrequires-python = ">=3.11"\n' });
    const r2 = await doctor(uvProject, machine("darwin", { git: "g", uv: "u" }));
    expect(r2.items.find((i) => i.id === "python-env")!.fix).toMatchObject({ commands: [["uv", "sync", "--python", "3.11"]] });
  });

  it("asks for a requirements file when a Python project has none", async () => {
    const root = folder({ "app.py": "from flask import Flask\n" });
    const r = await doctor(root, machine("linux", { git: "g", uv: "u" }));
    expect(r.items.find((i) => i.id === "python-env")).toMatchObject({ status: "warn", fix: { kind: "manual" } });
  });

  it("checks Node against .nvmrc, the lockfile's package manager and installed packages", async () => {
    const root = folder({ "package.json": JSON.stringify({ dependencies: { next: "15" } }), "pnpm-lock.yaml": "", ".nvmrc": "24\n" });
    const report = await doctor(root, machine("darwin", { git: "g", node: "n", brew: "b" }));
    const by = Object.fromEntries(report.items.map((i) => [i.id, i]));
    expect(by.node).toMatchObject({ status: "fail", fix: { kind: "command", commands: [["brew", "install", "node"]] } });
    expect(by.node!.detail).toContain(".nvmrc");
    expect(by["package-manager"]).toMatchObject({ status: "fail", fix: { commands: [["npm", "install", "--global", "pnpm"]] } });
    expect(by["js-deps"]).toMatchObject({ status: "fail", fix: { cwd: "project", commands: [["pnpm", "install"]] } });
    expect(by.uv).toBeUndefined(); // a JS-only project does not need uv
  });

  it("blocks sessions without git, and never suggests sudo", async () => {
    const report = await doctor(null, machine("linux", {}));
    expect(report.blocked).toBe(true);
    const git = report.items.find((i) => i.id === "git")!;
    expect(git.fix).toMatchObject({ kind: "manual" });
    expect(JSON.stringify(report)).not.toMatch(/"sudo"/);
    const ok = await doctor(null, machine("linux", { git: "g", node: "n", uv: "u" }));
    expect(ok).toMatchObject({ ok: true, blocked: false });
  });

  it("runs a fix only after its card is accepted, and reports a failing command plainly", async () => {
    const report = await doctor(null, machine("win32", { git: "g", winget: "w", node: "n" }));
    const uv = report.items.find((i) => i.id === "uv")!;
    const calls: string[] = [];
    const run: typeof runCommand = async (bin, args) => (calls.push([bin, ...args].join(" ")), { code: 0, stdout: "installed", stderr: "" });

    const reject = new ScriptedApprover(() => ({ kind: "reject" }));
    expect(await applyDoctorFix(null, uv, { approver: reject, run, home: tmpdir() })).toMatchObject({ ok: false, message: "Skipped." });
    expect(calls).toEqual([]);
    expect(reject.seen[0]).toMatchObject({ tool: "Setup", risk: "high", title: "Install uv" });
    expect(reject.seen[0]!.preview).toContain("$ winget install --id astral-sh.uv -e");

    const accept = new ScriptedApprover();
    expect(await applyDoctorFix(null, uv, { approver: accept, run, home: tmpdir() })).toMatchObject({ ok: true, output: "installed" });
    expect(calls).toHaveLength(1);

    const failing: typeof runCommand = async () => ({ code: 1, stdout: "", stderr: "no admin rights" });
    expect((await applyDoctorFix(null, uv, { approver: accept, run: failing, home: tmpdir() })).message).toMatch(/failed \(exit 1\)/);
    const project = report.items.find((i) => i.id === "git-identity");
    expect(project).toMatchObject({ status: "ok" });
  });
});

describe("paths inside the project", () => {
  it("keeps names that start with two dots, and refuses anything that climbs out", async () => {
    const { resolveInside } = await import("../src/paths.ts");
    const root = folder({ "..notes.md": "x", "src/a.ts": "" });
    expect(resolveInside(root, "..notes.md")?.rel).toBe("..notes.md");
    expect(resolveInside(root, "src/../src/a.ts")?.rel).toBe("src/a.ts");
    expect(resolveInside(root, "../outside.txt")).toBeNull();
    expect(resolveInside(root, path.join(tmpdir(), "elsewhere.txt"))).toBeNull();
  });
});
