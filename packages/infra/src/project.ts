import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { git } from "@workbench/core";
import { collectFacts, type Framework } from "@workbench/map";
import { chooseHost } from "./providers/host.ts";
import type { HostId, ProviderId, Resource } from "./types.ts";

/** What the providers need to know about the project to propose sensible steps. */
export interface ProjectContext {
  root: string;
  name: string;
  language: "javascript" | "python";
  framework: "nextjs" | "express" | "fastapi" | "flask" | null;
  /** Database libraries in use. */
  data: Framework[];
  /** Env var names the code reads. */
  envRead: string[];
  /** The GitHub repo behind `origin`, if any. */
  github: { owner: string; repo: string } | null;
  branch: string;
  resources: Resource[];
  /** Where the developer said the app should run, if they chose. */
  hostChoice: HostId | null;
  /** Where it runs: the linked host, else hostChoice, else what suits the framework. */
  host: HostId;
  /** The server app object, for start commands: `app` in app.py, `app` in index.js. */
  app: { kind: "fastapi" | "flask" | "express"; file: string; symbol: string } | null;
  /** package.json scripts, for build and start commands. */
  scripts: Record<string, string>;
  /** Which lockfile is present: decides npm, pnpm, yarn or bun. */
  packageManager: "npm" | "pnpm" | "yarn" | "bun";
  /** Python requirements as written, lowercased (requirements.txt and pyproject.toml). */
  pyRequirements: string;
  /** How Python dependencies are declared, for the install command. */
  pyManifest: "requirements" | "pyproject" | null;
}

export async function projectContext(root: string): Promise<ProjectContext> {
  const pf = await collectFacts(root);
  const facts = [...pf.facts.values()];
  const py = facts.filter((f) => f.lang === "python").length;
  const js = facts.length - py;
  const pkg = safeJson(path.join(root, "package.json")) as { name?: string; scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> } | null;
  const deps = new Set(Object.keys({ ...pkg?.dependencies, ...pkg?.devDependencies }));
  const pyText = ["pyproject.toml", "requirements.txt"].map((f) => safeRead(path.join(root, f))).join("\n").toLowerCase();
  const framework = deps.has("next") ? "nextjs" : /\bfastapi\b/.test(pyText) ? "fastapi" : /\bflask\b/.test(pyText) ? "flask" : deps.has("express") ? "express" : null;
  const data: Framework[] = [];
  if (deps.has("drizzle-orm")) data.push("drizzle");
  if (deps.has("prisma") || deps.has("@prisma/client")) data.push("prisma");
  if (/sqlalchemy|sqlmodel/.test(pyText)) data.push("sqlalchemy");
  const envRead = [...new Set(facts.flatMap((f) => f.env))].sort();
  const remote = (await git(root, ["remote", "get-url", "origin"]).catch(() => "")).trim();
  const m = /github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(remote);
  const branch = (await git(root, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => "main")).trim();
  const state = new InfraState(root);
  const resources = state.resources();
  const hostChoice = state.host();
  const appFact = facts.flatMap((f) => f.apps.map((a) => ({ ...a, file: f.file }))).sort((a, b) => a.file.split("/").length - b.file.split("/").length)[0];
  const packageManager = existsSync(path.join(root, "pnpm-lock.yaml")) ? "pnpm" : existsSync(path.join(root, "yarn.lock")) ? "yarn" : existsSync(path.join(root, "bun.lockb")) || existsSync(path.join(root, "bun.lock")) ? "bun" : "npm";
  return {
    root,
    name: slug(pkg?.name ?? /name\s*=\s*"([^"]+)"/.exec(pyText)?.[1] ?? path.basename(root)),
    language: py > js ? "python" : "javascript",
    framework,
    data,
    envRead,
    github: m ? { owner: m[1]!, repo: m[2]! } : null,
    branch,
    resources,
    hostChoice,
    host: chooseHost({ framework, resources, hostChoice }),
    app: appFact ? { kind: appFact.kind, file: appFact.file, symbol: appFact.symbol } : null,
    scripts: pkg?.scripts ?? {},
    packageManager,
    pyRequirements: pyText,
    pyManifest: existsSync(path.join(root, "requirements.txt")) ? "requirements" : existsSync(path.join(root, "pyproject.toml")) ? "pyproject" : null,
  };
}

/** Resources Workbench made for this project. Ids and names only, never secrets. Kept inside .git. */
export class InfraState {
  readonly file: string;
  constructor(root: string) {
    const gitDir = path.join(root, ".git");
    const base = existsSync(gitDir) && statSync(gitDir).isDirectory() ? path.join(gitDir, "workbench") : path.join(root, ".workbench");
    this.file = path.join(base, "infra.json");
  }
  private read(): { resources: Resource[]; host?: HostId } {
    const d = safeJson(this.file) as { resources?: Resource[]; host?: HostId } | null;
    return { resources: Array.isArray(d?.resources) ? d!.resources : [], ...(d?.host === "vercel" || d?.host === "render" ? { host: d.host } : {}) };
  }
  private write(d: { resources: Resource[]; host?: HostId }): void {
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(d, null, 2) + "\n");
  }
  resources(): Resource[] {
    return this.read().resources;
  }
  host(): HostId | null {
    return this.read().host ?? null;
  }
  setHost(host: HostId): void {
    this.write({ ...this.read(), host });
  }
  find(provider: ProviderId, kind: string): Resource | undefined {
    return this.resources().find((r) => r.provider === provider && r.kind === kind);
  }
  add(r: Resource): void {
    const d = this.read();
    this.write({ ...d, resources: [...d.resources.filter((x) => !(x.provider === r.provider && x.kind === r.kind)), r] });
  }
}

export const slug = (s: string) => s.toLowerCase().replace(/^@[^/]+\//, "").replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "app";
function safeRead(p: string): string {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return "";
  }
}
function safeJson(p: string): unknown {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}
