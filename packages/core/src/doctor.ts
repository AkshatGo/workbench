import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Gate } from "./gate.ts";
import { findOnPath, isStoreStub, runCommand, type RunOutput } from "./proc.ts";
import type { Approver } from "./types.ts";

/**
 * The toolchain doctor: before the first step, check that git, Node, the
 * package manager, uv and Python work for this project on this machine, and
 * offer each fix as a card. Nothing is installed without the developer's yes,
 * and nothing runs through a shell.
 */

export type DoctorStatus = "ok" | "warn" | "fail" | "skip";

export type DoctorFix =
  | { kind: "command"; title: string; what: string; commands: string[][]; cwd: "project" | "home" }
  | { kind: "manual"; text: string; url?: string };

export interface DoctorItem {
  id: string;
  title: string;
  status: DoctorStatus;
  detail: string;
  fix?: DoctorFix;
  /** Sessions cannot start until this is fixed. */
  blocks?: boolean;
}

export interface DoctorReport {
  platform: NodeJS.Platform;
  items: DoctorItem[];
  /** Nothing fails. Warnings are fine. */
  ok: boolean;
  /** Something stops sessions from starting. */
  blocked: boolean;
  ms: number;
}

export interface DoctorDeps {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
  find: (bin: string) => string | null;
  run: (bin: string, args: string[], cwd?: string) => Promise<RunOutput>;
}

const defaults = (): DoctorDeps => ({
  platform: process.platform,
  env: process.env,
  home: os.homedir(),
  find: (bin) => findOnPath(bin),
  run: (bin, args, cwd) => runCommand(bin, args, { cwd, timeoutMs: 20_000 }),
});

const MIN_GIT: [number, number] = [2, 25];
const DEFAULT_NODE_MAJOR = 20;

export async function doctor(root: string | null, over: Partial<DoctorDeps> = {}): Promise<DoctorReport> {
  const t0 = Date.now();
  const d = { ...defaults(), ...over };
  const p = root ? project(root) : null;
  const items: DoctorItem[] = [];
  const win = d.platform === "win32";
  const mac = d.platform === "darwin";
  const brew = mac && !!d.find("brew");
  const winget = win && !!d.find("winget");
  const install = (id: { winget?: string; brew?: string }, title: string, url: string, text: string): DoctorFix =>
    winget && id.winget
      ? { kind: "command", title, what: `Install with winget (Windows' package manager). Restart Workbench afterwards so it sees the new PATH.`, commands: [["winget", "install", "--id", id.winget, "-e", "--accept-source-agreements", "--accept-package-agreements"]], cwd: "home" }
      : brew && id.brew
        ? { kind: "command", title, what: "Install with Homebrew.", commands: [["brew", "install", id.brew]], cwd: "home" }
        : { kind: "manual", text, url };

  // git: every checkpoint and undo depends on it.
  const gitV = d.find("git") ? await d.run("git", ["--version"]) : null;
  const gv = gitV && gitV.code === 0 ? /(\d+)\.(\d+)(?:\.(\d+))?/.exec(gitV.stdout) : null;
  if (!gv) {
    items.push({ id: "git", title: "git", status: "fail", blocks: true, detail: "git is not installed or not on PATH. Workbench saves every step as a git commit.", fix: install({ winget: "Git.Git", brew: "git" }, "Install git", "https://git-scm.com/downloads", mac ? "Run `xcode-select --install`, or install git from git-scm.com." : "Install git with your package manager (for example `sudo apt install git`).") });
  } else {
    const [maj, min] = [Number(gv[1]), Number(gv[2])];
    const old = maj < MIN_GIT[0] || (maj === MIN_GIT[0] && min < MIN_GIT[1]);
    items.push({ id: "git", title: "git", status: old ? "fail" : "ok", blocks: old, detail: old ? `git ${gv[0]} is too old; Workbench needs ${MIN_GIT.join(".")} or newer for worktrees.` : `git ${gv[0]}`, ...(old ? { fix: install({ winget: "Git.Git", brew: "git" }, "Update git", "https://git-scm.com/downloads", "Update git with your package manager.") } : {}) });
    const email = await d.run("git", ["config", "user.email"], root ?? d.home);
    const name = await d.run("git", ["config", "user.name"], root ?? d.home);
    const who = email.code === 0 && name.code === 0 ? `${name.stdout.trim()} <${email.stdout.trim()}>` : null;
    items.push({ id: "git-identity", title: "Your name on commits", status: who ? "ok" : "warn", detail: who ?? "git has no name and email, so Workbench signs checkpoints as \"Workbench\". Set yours so the history shows who did the work.", ...(who ? {} : { fix: { kind: "manual", text: 'git config --global user.name "Your Name"\ngit config --global user.email "you@example.com"' } }) });
    if (win) {
      const lp = await d.run("git", ["config", "--get", "core.longpaths"], root ?? d.home);
      const on = lp.code === 0 && lp.stdout.trim() === "true";
      items.push({ id: "git-longpaths", title: "Long file paths", status: on ? "ok" : "warn", detail: on ? "git handles paths over 260 characters." : "Windows limits paths to 260 characters; deep node_modules and Python packages can fail to check out.", ...(on ? {} : { fix: { kind: "command", title: "Let git use long paths", what: "Sets core.longpaths in your global git config.", commands: [["git", "config", "--global", "core.longpaths", "true"]], cwd: "home" } }) });
    }
  }

  // Node and the project's package manager.
  const needNode = !p || p.js;
  if (needNode) {
    const want = p?.nodeMajor ?? DEFAULT_NODE_MAJOR;
    const nv = d.find("node") ? await d.run("node", ["--version"]) : null;
    const m = nv && nv.code === 0 ? /v?(\d+)\.(\d+)\.(\d+)/.exec(nv.stdout) : null;
    const nodeFix = install({ winget: "OpenJS.NodeJS.LTS", brew: "node" }, "Install Node.js LTS", "https://nodejs.org/en/download", "Install the Node.js LTS from nodejs.org, or with fnm/nvm.");
    if (!m) items.push({ id: "node", title: "Node.js", status: p?.js ? "fail" : "warn", detail: p?.js ? "Node.js is not on PATH. This project needs it to install, test and build." : "Node.js is not on PATH. JavaScript projects need it.", fix: nodeFix });
    else {
      const major = Number(m[1]);
      const low = major < want;
      items.push({ id: "node", title: "Node.js", status: low ? (p?.js ? "fail" : "warn") : "ok", detail: low ? `Node ${m[0]} is older than ${want}${p?.nodeSource ? `, which ${p.nodeSource} asks for` : ""}.` : `Node ${m[0]}`, ...(low ? { fix: nodeFix } : {}) });
    }
    if (p?.js) {
      const pm = p.pm;
      if (pm !== "npm" && !d.find(pm)) {
        items.push({ id: "package-manager", title: pm, status: "fail", detail: `The lockfile says ${pm}, but ${pm} is not installed.`, fix: pm === "bun" ? { kind: "manual", text: "Install bun from bun.sh.", url: "https://bun.sh" } : { kind: "command", title: `Install ${pm}`, what: `Installs ${pm} globally with npm.`, commands: [["npm", "install", "--global", pm]], cwd: "home" } });
      }
      if (p.hasDeps) {
        const nm = path.join(root!, "node_modules");
        const stale = existsSync(nm) && p.lockfile && mtime(path.join(root!, p.lockfile)) > mtime(nm) + 1000;
        const missing = !existsSync(nm);
        items.push({ id: "js-deps", title: "JavaScript packages", status: missing ? "fail" : stale ? "warn" : "ok", detail: missing ? "node_modules is missing: nothing will run until packages are installed." : stale ? `${p.lockfile} changed after the last install.` : "Installed.", ...(missing || stale ? { fix: { kind: "command", title: `Install packages (${pm} install)`, what: "Installs this project's packages from its lockfile.", commands: [[pm, "install"]], cwd: "project" } } : {}) });
      }
    }
  }

  // uv and Python. uv also runs Cleanup's Python analyzers.
  const hasUv = !!d.find("uv");
  const uvFix = install({ winget: "astral-sh.uv", brew: "uv" }, "Install uv", "https://docs.astral.sh/uv/getting-started/installation/", "Install uv from docs.astral.sh/uv (one standalone binary; it manages Python for you).");
  if (p?.py || !p) {
    items.push({ id: "uv", title: "uv", status: hasUv ? "ok" : p?.py ? "fail" : "warn", detail: hasUv ? "Installed. It installs the right Python and keeps packages in .venv." : p?.py ? "uv is not installed. Workbench uses it to install Python and this project's packages without touching the rest of your machine." : "uv is not installed. Python projects and Cleanup's Python checks need it.", ...(hasUv ? {} : { fix: uvFix }) });
  }
  if (p?.py) {
    const venvPy = win ? path.join(root!, ".venv", "Scripts", "python.exe") : path.join(root!, ".venv", "bin", "python");
    const pyArg = p.pyVersion ? ["--python", p.pyVersion] : [];
    const setup: string[][] = p.uvProject ? [["uv", "sync", ...pyArg]] : [["uv", "venv", ...pyArg], ...(p.requirements ? [["uv", "pip", "install", "-r", p.requirements]] : [])];
    const fix: DoctorFix = hasUv ? { kind: "command", title: p.uvProject ? "Create .venv and install packages (uv sync)" : "Create .venv and install packages", what: `Creates a virtual environment in .venv${p.pyVersion ? ` with Python ${p.pyVersion}` : ""} and installs this project's packages into it. Nothing outside the project changes.`, commands: setup, cwd: "project" } : uvFix;
    if (!p.pyManifest) {
      items.push({ id: "python-env", title: "Python packages", status: "warn", detail: "There is no requirements.txt or pyproject.toml, so nobody (you, Workbench or a host) can tell which packages this code needs.", fix: { kind: "manual", text: "List the packages you import in requirements.txt, one per line (for example `flask`), or run `uv init` and `uv add flask`." } });
    } else if (!existsSync(venvPy)) {
      const sys = d.find(win ? "python" : "python3");
      const stub = win && isStoreStub(sys);
      items.push({ id: "python-env", title: "Python environment", status: "fail", detail: stub ? "There is no .venv, and `python` on this machine is the Microsoft Store shortcut, not Python." : "There is no .venv in this project, so its packages are not installed.", fix });
    } else {
      const r = await d.run(venvPy, ["--version"], root!);
      const v = /Python (\d+\.\d+(?:\.\d+)?)/.exec(r.stdout + r.stderr)?.[1];
      const tooOld = v && p.pyVersion && cmpVer(v, p.pyVersion) < 0;
      items.push({ id: "python-env", title: "Python environment", status: !v ? "fail" : tooOld ? "warn" : "ok", detail: !v ? ".venv is broken (often after the folder moved). Recreate it." : tooOld ? `.venv has Python ${v}; the project asks for ${p.pyVersion}.` : `.venv with Python ${v}`, ...(!v || tooOld ? { fix } : {}) });
    }
  }

  // Windows folders that trip up tools.
  if (win && root) {
    const odd = /[^\x20-\x7e]/.test(root);
    const spaces = / /.test(root);
    const long = root.length > 150;
    const onedrive = /[\\/]OneDrive[^\\/]*[\\/]/i.test(root);
    const problems = [odd && "non-English characters", spaces && "spaces", long && `${root.length} characters`, onedrive && "OneDrive syncing (it locks files during installs)"].filter(Boolean) as string[];
    items.push({ id: "folder", title: "Project folder", status: problems.length ? "warn" : "ok", detail: problems.length ? `The path has ${problems.join(", ")}. Some Python and native build tools fail on such paths.` : root, ...(problems.length ? { fix: { kind: "manual", text: "Move the project to a short path such as C:\\code\\my-app, then open it from there." } } : {}) });
  }

  return { platform: d.platform, items, ok: !items.some((i) => i.status === "fail"), blocked: items.some((i) => i.blocks && i.status === "fail"), ms: Date.now() - t0 };
}

export interface FixResult {
  ok: boolean;
  message: string;
  output: string;
}

/** Run one item's fix after the developer accepts its card. Returns what happened, in plain words. */
export async function applyDoctorFix(
  root: string | null,
  item: DoctorItem,
  opts: { approver: Approver; onEvent?: ConstructorParameters<typeof Gate>[0]["onEvent"]; onData?: (stream: "stdout" | "stderr", text: string) => void; run?: typeof runCommand; home?: string; signal?: AbortSignal },
): Promise<FixResult> {
  const fix = item.fix;
  if (!fix) return { ok: false, message: "Nothing to fix.", output: "" };
  if (fix.kind === "manual") return { ok: false, message: fix.text, output: "" };
  const cwd = fix.cwd === "project" ? root : (opts.home ?? os.homedir());
  if (!cwd) return { ok: false, message: "Open a project first.", output: "" };
  const gate = new Gate({ root: root ?? cwd, approver: opts.approver, onEvent: opts.onEvent });
  const r = await gate.check({ tool: "Setup", input: { title: fix.title, what: fix.what, commands: fix.commands, ...(fix.cwd === "project" ? { cwd: "this project" } : {}) } }, undefined, opts.signal);
  if (!r.allowed) return { ok: false, message: "Skipped.", output: "" };
  const run = opts.run ?? runCommand;
  let output = "";
  for (const [bin, ...args] of fix.commands) {
    const res = await run(bin!, args, { cwd, timeoutMs: 15 * 60_000, signal: opts.signal, onData: opts.onData });
    output += res.stdout + res.stderr;
    if (res.missing) return { ok: false, message: `${bin} is not installed or not on PATH.`, output };
    if (res.code !== 0) return { ok: false, message: `${[bin, ...args].join(" ")} failed (exit ${res.code}). The output says why.`, output };
  }
  return { ok: true, message: `${fix.title}: done.`, output };
}

interface ProjectFacts {
  js: boolean;
  py: boolean;
  pm: "npm" | "pnpm" | "yarn" | "bun";
  lockfile: string | null;
  hasDeps: boolean;
  nodeMajor: number | null;
  nodeSource: string | null;
  pyVersion: string | null;
  pyManifest: boolean;
  uvProject: boolean;
  requirements: string | null;
}

function project(root: string): ProjectFacts {
  const has = (f: string) => existsSync(path.join(root, f));
  const read = (f: string) => {
    try {
      return readFileSync(path.join(root, f), "utf8");
    } catch {
      return "";
    }
  };
  let pkg: { dependencies?: object; devDependencies?: object; engines?: { node?: string } } | null = null;
  try {
    pkg = has("package.json") ? JSON.parse(read("package.json")) : null;
  } catch {
    pkg = {};
  }
  const pm = has("pnpm-lock.yaml") ? "pnpm" : has("yarn.lock") ? "yarn" : has("bun.lockb") || has("bun.lock") ? "bun" : "npm";
  const lockfile = ["pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb", "package-lock.json"].find(has) ?? null;
  let nodeMajor: number | null = null;
  let nodeSource: string | null = null;
  for (const f of [".nvmrc", ".node-version"]) {
    const m = /(\d+)/.exec(read(f));
    if (m) {
      nodeMajor = Number(m[1]);
      nodeSource = f;
      break;
    }
  }
  if (nodeMajor === null && pkg?.engines?.node) {
    const m = /(\d+)/.exec(pkg.engines.node);
    if (m) {
      nodeMajor = Number(m[1]);
      nodeSource = "package.json engines";
    }
  }
  const pyproject = read("pyproject.toml");
  const manifest = !!pyproject || has("requirements.txt") || has("setup.py");
  let loosePy = false;
  try {
    loosePy = !manifest && readdirSync(root).some((f) => f.endsWith(".py"));
  } catch {
    /* unreadable folder */
  }
  const py = manifest || loosePy;
  const pinned = /(\d+\.\d+(?:\.\d+)?)/.exec(read(".python-version"))?.[1] ?? /requires-python\s*=\s*["'][^"'\d]*(\d+\.\d+)/.exec(pyproject)?.[1] ?? null;
  return {
    js: !!pkg,
    py,
    pm,
    lockfile,
    hasDeps: !!pkg && Object.keys({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) }).length > 0,
    nodeMajor,
    nodeSource,
    pyVersion: pinned,
    pyManifest: manifest,
    uvProject: has("uv.lock") || /^\s*\[project\]/m.test(pyproject),
    requirements: has("requirements.txt") ? "requirements.txt" : null,
  };
}

const mtime = (p: string) => {
  try {
    return statSync(p).mtimeMs;
  } catch {
    return 0;
  }
};

function cmpVer(a: string, b: string): number {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d;
  }
  return 0;
}
