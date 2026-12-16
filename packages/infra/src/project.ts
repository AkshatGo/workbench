import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { git } from "@workbench/core";
import { collectFacts, type Framework } from "@workbench/map";
import type { ProviderId, Resource } from "./types.ts";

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
}

export async function projectContext(root: string): Promise<ProjectContext> {
  const pf = await collectFacts(root);
  const facts = [...pf.facts.values()];
  const py = facts.filter((f) => f.lang === "python").length;
  const js = facts.length - py;
  const pkg = safeJson(path.join(root, "package.json")) as { name?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> } | null;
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
  return {
    root,
    name: slug(pkg?.name ?? /name\s*=\s*"([^"]+)"/.exec(pyText)?.[1] ?? path.basename(root)),
    language: py > js ? "python" : "javascript",
    framework,
    data,
    envRead,
    github: m ? { owner: m[1]!, repo: m[2]! } : null,
    branch,
    resources: new InfraState(root).resources(),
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
  resources(): Resource[] {
    const d = safeJson(this.file) as { resources?: Resource[] } | null;
    return Array.isArray(d?.resources) ? d!.resources : [];
  }
  find(provider: ProviderId, kind: string): Resource | undefined {
    return this.resources().find((r) => r.provider === provider && r.kind === kind);
  }
  add(r: Resource): void {
    const list = this.resources().filter((x) => !(x.provider === r.provider && x.kind === r.kind));
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify({ resources: [...list, r] }, null, 2) + "\n");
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
