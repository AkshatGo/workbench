import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import type { FileFacts } from "./facts.ts";
import { jsFacts, nextMethods } from "./js.ts";
import { grammarFor } from "./parser.ts";
import { pyFacts } from "./py.ts";
import { sdkFor } from "./sdks.ts";
import type { BuildMap, Framework, Lane, MapBox, MapEdge } from "./types.ts";

const IGNORE_DIRS = new Set(["node_modules", ".git", ".next", "dist", "build", "out", ".venv", "venv", "env", "__pycache__", ".turbo", ".vercel", "coverage", ".pytest_cache", ".mypy_cache", ".ruff_cache", "site-packages", ".idea", ".vscode"]);
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_FILES = 8000;
const REACH_DEPTH = 5;

export interface BuildOptions {
  maxFiles?: number;
}

/** Scan a project and produce its Build Map. */
export interface ProjectFacts {
  root: string;
  files: string[];
  facts: Map<string, FileFacts>;
  resolver: Resolver;
  notes: string[];
}

/** Parse every source file once. Shared by the Build Map and Cleanup. */
export async function collectFacts(rootIn: string, opts: BuildOptions = {}): Promise<ProjectFacts> {
  const root = path.resolve(rootIn);
  const all = listFiles(root, opts.maxFiles ?? MAX_FILES);
  const notes: string[] = [];
  if (all.truncated) notes.push(`Only the first ${opts.maxFiles ?? MAX_FILES} files were scanned.`);
  const facts = new Map<string, FileFacts>();
  for (const rel of all.files) {
    const g = grammarFor(rel);
    if (!g) continue;
    const abs = path.join(root, rel);
    if (statSync(abs).size > MAX_FILE_BYTES) continue;
    const src = readFileSync(abs, "utf8");
    try {
      facts.set(rel, g === "python" ? await pyFacts(rel, src) : await jsFacts(rel, src, g));
    } catch {
      notes.push(`Could not parse ${rel}.`);
    }
  }
  return { root, files: all.files, facts, resolver: new Resolver(root, new Set(all.files)), notes };
}

/** Scan a project and produce its Build Map. */
export async function buildMap(rootIn: string, opts: BuildOptions = {}): Promise<BuildMap> {
  const t0 = Date.now();
  const collected = await collectFacts(rootIn, opts);
  const { root, facts, resolver, notes } = collected;
  const all = { files: collected.files };
  const parsed = facts.size;

  const languages: BuildMap["languages"] = [];
  if ([...facts.values()].some((f) => f.lang === "javascript")) languages.push("javascript");
  if ([...facts.values()].some((f) => f.lang === "python")) languages.push("python");

  const frameworks = new Set<Framework>();
  const deps = readDeps(root);
  if (deps.has("next")) frameworks.add("nextjs");
  if (deps.has("drizzle-orm")) frameworks.add("drizzle");
  if (deps.has("prisma") || deps.has("@prisma/client") || all.files.some((f) => f.endsWith("schema.prisma"))) frameworks.add("prisma");
  for (const f of facts.values()) {
    for (const a of f.apps) frameworks.add(a.kind);
    if (f.lang === "python" && f.imports.some((i) => i.source === "sqlalchemy" || i.source.startsWith("sqlalchemy.") || i.source === "sqlmodel" || i.source === "flask_sqlalchemy")) frameworks.add("sqlalchemy");
  }

  const boxes: MapBox[] = [];
  const edges: MapEdge[] = [];
  const box = (b: MapBox) => {
    if (!boxes.some((x) => x.id === b.id)) boxes.push(b);
    return b.id;
  };
  /** Which files each box's code lives in (its entry file). */
  const entryOf = new Map<string, string>();

  // 2. Pages and API routes.
  if (frameworks.has("nextjs")) {
    for (const rel of all.files) {
      const r = nextRoute(rel);
      if (!r) continue;
      if (r.kind === "page") {
        entryOf.set(box({ id: `page:${r.path}`, lane: "pages", label: r.path, detail: "Page", file: rel, line: 1 }), rel);
      } else {
        const f = facts.get(rel);
        const methods = r.pagesApi ? ["ANY"] : f ? nextMethods(f) : [];
        const label = `${methods.length ? methods.join(",") : "ANY"} ${r.path}`;
        entryOf.set(box({ id: `api:${r.path}`, lane: "api", label, detail: "Next.js route handler", file: rel, line: 1 }), rel);
      }
    }
  }

  // Express / FastAPI / Flask: resolve router prefixes through mounts.
  const prefixFor = mountPrefixes(facts, resolver);
  for (const f of facts.values()) {
    for (const route of f.routes) {
      const ownPrefix = (route.owner && f.routerPrefixes[route.owner]) || "";
      const mount = prefixFor.get(`${f.file}#${route.owner ?? ""}`) ?? prefixFor.get(`${f.file}#*`) ?? "";
      const kind = f.lang === "python" ? (f.imports.some((i) => i.source.startsWith("flask")) ? "Flask" : "FastAPI") : "Express";
      // Flask: register_blueprint(url_prefix=) replaces the Blueprint's own prefix; elsewhere prefixes add up.
      const full = normalisePath(kind === "Flask" && mount ? mount + route.path : mount + ownPrefix + route.path);
      if (route.view) {
        // A server-rendered page: the route returns HTML from a template.
        const id = `page:${full}`;
        if (!boxes.some((b) => b.id === id)) {
          box({ id, lane: "pages", label: full, detail: `${kind} page${route.handler ? ` → ${route.handler}()` : ""} renders ${route.view}`, file: f.file, line: route.line });
          entryOf.set(id, f.file);
        }
        continue;
      }
      const id = `api:${full}`;
      const existing = boxes.find((b) => b.id === id);
      if (existing) {
        const methods = new Set(existing.label.split(" ")[0]!.split(","));
        methods.add(route.method);
        existing.label = `${[...methods].join(",")} ${full}`;
      } else {
        box({ id, lane: "api", label: `${route.method} ${full}`, detail: `${kind} route${route.handler ? ` → ${route.handler}()` : ""}`, file: f.file, line: route.line });
        entryOf.set(id, f.file);
      }
    }
  }

  // Static files served by the app.
  for (const f of facts.values()) {
    for (const st of f.statics) {
      if (!all.files.some((x) => x.startsWith(st.dir.replace(/\/$/, "") + "/"))) continue;
      box({ id: `page:static:${st.dir}`, lane: "pages", label: `${st.dir.replace(/\/$/, "")}/`, detail: "Static files", file: f.file, line: st.line });
    }
  }

  // 3. Data: tables and database drivers.
  const tableBySymbol = new Map<string, string>(); // `${file}#${symbol}` -> box id
  for (const f of facts.values()) {
    for (const t of f.tables) {
      const orm = t.orm ?? (f.lang === "python" ? "SQLAlchemy" : "Drizzle");
      const detail = orm === "Mongoose" ? `Collection (Mongoose model ${t.symbol})` : orm === "Drizzle" ? "Table (Drizzle)" : `Table (${orm} model ${t.symbol})`;
      const id = box({ id: `table:${t.name}`, lane: "data", label: t.name, detail, file: f.file, line: t.line });
      tableBySymbol.set(`${f.file}#${t.symbol}`, id);
    }
  }
  for (const rel of all.files.filter((f) => f.endsWith("schema.prisma"))) {
    const src = readFileSync(path.join(root, rel), "utf8");
    src.split("\n").forEach((l, i) => {
      const m = /^\s*model\s+(\w+)\s*\{/.exec(l);
      if (m) box({ id: `table:${m[1]!.toLowerCase()}`, lane: "data", label: m[1]!, detail: "Table (Prisma model)", file: rel, line: i + 1 });
    });
  }

  // 4. AI and services from SDK imports.
  const sdkBoxOf = (module: string, lang: "javascript" | "python") => {
    const info = sdkFor(module, lang)!;
    return box({ id: `${info.lane}:${info.label}`, lane: info.lane, label: info.label, detail: info.lane === "ai" ? "LLM provider" : info.lane === "data" ? "Database" : "External service" });
  };
  for (const f of facts.values()) for (const m of f.sdkModules) sdkBoxOf(m, f.lang);
  const envAll = new Set([...facts.values()].flatMap((f) => f.env));
  if ([...envAll].some((e) => /^(DATABASE_URL|POSTGRES_URL|PG(HOST|DATABASE))$/.test(e)) && !boxes.some((b) => b.lane === "data" && b.id.startsWith("data:"))) {
    box({ id: "data:Postgres", lane: "data", label: "Postgres", detail: "Database (from DATABASE_URL)" });
  }

  // 5. Deploy targets.
  const deployFiles: Array<[RegExp, string]> = [
    [/^vercel\.json$/, "Vercel"],
    [/^render\.ya?ml$/, "Render"],
    [/^fly\.toml$/, "Fly.io"],
    [/^netlify\.toml$/, "Netlify"],
    [/^railway\.(json|toml)$/, "Railway"],
    [/^Procfile$/, "Procfile host"],
    [/^Dockerfile$/, "Docker"],
  ];
  for (const rel of all.files) {
    for (const [re, label] of deployFiles) if (re.test(rel)) box({ id: `deploy:${label}`, lane: "deploy", label, detail: `Deploy config (${rel})`, file: rel, line: 1 });
  }
  if (frameworks.has("nextjs") && !boxes.some((b) => b.lane === "deploy")) {
    notes.push("No deploy config found; Next.js apps usually deploy to Vercel with zero config.");
  }

  // 6. Edges: from each page/route, follow local imports and connect what it reaches.
  const dbBox = boxes.find((b) => b.lane === "data" && !b.id.startsWith("table:"));
  for (const [id, entry] of entryOf) {
    const reached = reach(entry, facts, resolver);
    const seen = new Set<string>();
    const link = (to: string, via: string) => {
      if (to === id || seen.has(to)) return;
      seen.add(to);
      edges.push({ from: id, to, via });
    };
    for (const file of reached) {
      const f = facts.get(file);
      if (!f) continue;
      for (const imp of f.imports) {
        const target = resolver.resolve(file, imp.source, f.lang);
        if (target) {
          for (const nm of imp.names) {
            const t = tableBySymbol.get(`${target}#${nm}`);
            if (t) link(t, `uses ${nm} (${target})`);
          }
          if (imp.names.includes("*")) for (const [k, t] of tableBySymbol) if (k.startsWith(`${target}#`)) link(t, `imports ${target}`);
        }
        if (sdkFor(imp.source, f.lang)) link(sdkBoxOf(imp.source, f.lang), `${file} imports ${imp.source}`);
      }
      if (dbBox && f.env.some((e) => /^(DATABASE_URL|POSTGRES_URL|PG(HOST|DATABASE)|MONGODB_URI|MONGO_URL)$/.test(e))) link(dbBox.id, `${file} reads ${f.env.find((e) => /URL|URI|PG/.test(e))}`);
      // Pages that fetch API routes.
      for (const fe of f.fetches) {
        const api = boxes.find((b) => b.lane === "api" && routeMatches(b.id.slice(4), fe.url));
        if (api) link(api.id, `fetch ${fe.url} (${file}:${fe.line})`);
      }
    }
  }

  // 7. Coverage. Anything not covered by a framework parser gets an honest folder map.
  const routed = boxes.some((b) => b.lane === "api" || b.lane === "pages");
  const coverage: BuildMap["coverage"] = routed ? "full" : "partial";
  if (!routed) {
    notes.push("No supported framework found (Next.js, Express, FastAPI, Flask). Showing a folder-level map instead; it may miss connections.");
    // Group by top folder; if everything sits in one folder (src/), go one level deeper.
    const tops = new Set([...facts.keys()].map((r) => (r.includes("/") ? r.split("/")[0]! : ".")));
    const depth = tops.size === 1 && !tops.has(".") ? 2 : 1;
    const moduleOf = (rel: string) => {
      const parts = rel.split("/");
      return parts.length > depth ? parts.slice(0, depth).join("/") : parts.length > 1 ? parts.slice(0, -1).join("/") : ".";
    };
    const dirs = new Map<string, number>();
    for (const rel of facts.keys()) dirs.set(moduleOf(rel), (dirs.get(moduleOf(rel)) ?? 0) + 1);
    for (const [d, n] of dirs) box({ id: `module:${d}`, lane: "modules", label: d === "." ? "(root)" : `${d}/`, detail: `${n} source file${n === 1 ? "" : "s"}` });
    for (const f of facts.values()) {
      const from = `module:${moduleOf(f.file)}`;
      for (const imp of f.imports) {
        const t = resolver.resolve(f.file, imp.source, f.lang);
        if (!t) continue;
        const to = `module:${moduleOf(t)}`;
        if (to !== from && !edges.some((e) => e.from === from && e.to === to)) edges.push({ from, to, via: `${f.file} imports ${t}` });
      }
    }
  }

  return {
    root,
    languages,
    frameworks: [...frameworks].sort(),
    coverage,
    notes,
    boxes: sortBoxes(boxes),
    edges,
    stats: { files: all.files.length, parsed, ms: Date.now() - t0 },
  };
}

function listFiles(root: string, max: number): { files: string[]; truncated: boolean } {
  const files: string[] = [];
  const stack = [""];
  let truncated = false;
  while (stack.length) {
    const rel = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => b.name.localeCompare(a.name));
    for (const e of entries) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!IGNORE_DIRS.has(e.name) && !e.name.startsWith(".")) stack.push(p);
      } else if (e.isFile()) {
        if (files.length >= max) {
          truncated = true;
          return { files: files.sort(), truncated };
        }
        files.push(p);
      }
    }
  }
  return { files: files.sort(), truncated };
}

function readDeps(root: string): Set<string> {
  const deps = new Set<string>();
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    for (const k of ["dependencies", "devDependencies"]) for (const d of Object.keys(pkg[k] ?? {})) deps.add(d);
  } catch {
    /* no package.json */
  }
  return deps;
}

/** Next.js file-system routing: app router and pages router. */
export function nextRoute(rel: string): { kind: "page" | "api"; path: string; pagesApi?: boolean } | null {
  const m = /^(?:src\/)?app\/(.*?)\/?(page|route)\.(tsx|ts|jsx|js|mdx)$/.exec(rel) ?? /^(?:src\/)?app\/()(page|route)\.(tsx|ts|jsx|js|mdx)$/.exec(rel);
  if (m) {
    const segs = (m[1] ?? "").split("/").filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith("@") && !s.startsWith("_"));
    return { kind: m[2] === "page" ? "page" : "api", path: "/" + segs.join("/") };
  }
  const p = /^(?:src\/)?pages\/(.*)\.(tsx|ts|jsx|js)$/.exec(rel);
  if (p) {
    const name = p[1]!;
    if (/(^|\/)_(app|document|error)$/.test(name)) return null;
    const route = "/" + name.replace(/(^|\/)index$/, "").replace(/\/$/, "");
    return name.startsWith("api/") ? { kind: "api", path: route, pagesApi: true } : { kind: "page", path: route };
  }
  return null;
}

function normalisePath(p: string): string {
  const out = ("/" + p).replace(/\/+/g, "/");
  return out.length > 1 ? out.replace(/\/$/, "") : out;
}

/** Does a fetched URL match a route path with [param], {param} or :param segments? */
export function routeMatches(route: string, url: string): boolean {
  const r = route.split("/").filter(Boolean);
  const u = url.split("/").filter(Boolean);
  if (r.some((s) => /^\[\.\.\./.test(s))) return u.length >= r.length - 1 && r.slice(0, -1).every((s, i) => isParam(s) || s === u[i]);
  if (r.length !== u.length) return false;
  return r.every((s, i) => isParam(s) || u[i] === ":param" || s === u[i]);
}
const isParam = (s: string) => /^\[.*\]$|^\{.*\}$|^:/.test(s);

/** For each router (file#var), the prefix it is mounted at. `file#*` means the file's router, whatever its name. */
function mountPrefixes(facts: Map<string, FileFacts>, resolver: Resolver): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of facts.values()) {
    for (const m of f.mounts) {
      const local = Object.keys(f.routerPrefixes).includes(m.target) || f.routes.some((r) => r.owner === m.target);
      if (local) {
        out.set(`${f.file}#${m.target}`, m.prefix);
        continue;
      }
      // Imported router: `from .routers import users` + include_router(users.router) or app.use("/x", usersRouter)
      const [head, attr] = m.target.split(".");
      for (const imp of f.imports) {
        if (!imp.names.includes(head!)) continue;
        const sub = f.lang === "python" ? `${imp.source}${imp.source.endsWith(".") ? "" : "."}${head}` : `${imp.source}/${head}`;
        const target = (imp.names.includes("*") ? null : resolver.resolve(f.file, sub, f.lang)) ?? resolver.resolve(f.file, imp.source, f.lang);
        if (!target) continue;
        out.set(`${target}#${attr ?? "*"}`, m.prefix);
        if (!attr) out.set(`${target}#*`, m.prefix);
      }
    }
  }
  return out;
}

/** Files reachable from `entry` through local imports, up to a depth. */
function reach(entry: string, facts: Map<string, FileFacts>, resolver: Resolver): Set<string> {
  const seen = new Set([entry]);
  let frontier = [entry];
  for (let d = 0; d < REACH_DEPTH && frontier.length; d++) {
    const next: string[] = [];
    for (const file of frontier) {
      const f = facts.get(file);
      // A router imported only to be mounted is not part of this file's own routes.
      const mounted = new Set((f?.mounts ?? []).map((m) => m.target.split(".")[0]!));
      for (const imp of f?.imports ?? []) {
        if (imp.names.length > 0 && imp.names.every((n) => mounted.has(n))) continue;
        const t = resolver.resolve(file, imp.source, f!.lang);
        if (t && !seen.has(t)) {
          seen.add(t);
          next.push(t);
        }
      }
    }
    frontier = next;
  }
  return seen;
}

/** Resolves import specifiers to project files. */
export class Resolver {
  private aliases: Array<{ prefix: string; targets: string[] }> = [];
  private cache = new Map<string, string | null>();

  constructor(
    private root: string,
    private files: Set<string>,
  ) {
    for (const cfg of ["tsconfig.json", "jsconfig.json"]) {
      const p = path.join(root, cfg);
      if (!existsSync(p)) continue;
      try {
        const json = JSON.parse(readFileSync(p, "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1"));
        const base = json.compilerOptions?.baseUrl ?? ".";
        for (const [k, v] of Object.entries<string[]>(json.compilerOptions?.paths ?? {})) {
          this.aliases.push({ prefix: k.replace(/\*$/, ""), targets: v.map((t) => path.posix.join(base, t.replace(/\*$/, ""))) });
        }
      } catch {
        /* unreadable config */
      }
    }
    if (!this.aliases.some((a) => a.prefix === "@/")) {
      this.aliases.push({ prefix: "@/", targets: files.has("src") || [...files].some((f) => f.startsWith("src/")) ? ["src/", ""] : [""] });
    }
  }

  resolve(fromFile: string, spec: string, lang: "javascript" | "python"): string | null {
    const key = `${fromFile}\0${spec}`;
    if (this.cache.has(key)) return this.cache.get(key)!;
    const r = lang === "python" ? this.resolvePy(fromFile, spec) : this.resolveJs(fromFile, spec);
    this.cache.set(key, r);
    return r;
  }

  private resolveJs(from: string, spec: string): string | null {
    let bases: string[] = [];
    if (spec.startsWith(".")) bases = [path.posix.normalize(path.posix.join(path.posix.dirname(from), spec))];
    else {
      for (const a of this.aliases) if (spec.startsWith(a.prefix)) bases.push(...a.targets.map((t) => path.posix.normalize(path.posix.join(t, spec.slice(a.prefix.length)))));
    }
    for (const b of bases) {
      const stripped = b.replace(/\.(js|jsx|mjs)$/, "");
      for (const cand of [b, ...[".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"].map((e) => stripped + e), ...["ts", "tsx", "js", "jsx"].map((e) => `${b}/index.${e}`)]) {
        if (this.files.has(cand)) return cand;
      }
    }
    return null;
  }

  private resolvePy(from: string, spec: string): string | null {
    let dir: string;
    let rest: string;
    const m = /^(\.+)(.*)$/.exec(spec);
    if (m) {
      dir = path.posix.dirname(from);
      for (let i = 1; i < m[1]!.length; i++) dir = path.posix.dirname(dir);
      rest = m[2]!;
      return this.pyCandidate(dir === "." ? "" : dir, rest);
    }
    for (const base of ["", "src", "app", "backend", "api"]) {
      const r = this.pyCandidate(base, spec);
      if (r) return r;
    }
    return null;
  }

  private pyCandidate(dir: string, dotted: string): string | null {
    const sub = dotted.split(".").filter(Boolean).join("/");
    const base = [dir, sub].filter(Boolean).join("/");
    for (const cand of [`${base}.py`, `${base}/__init__.py`]) if (this.files.has(cand)) return cand;
    return null;
  }
}

const LANE_ORDER: Lane[] = ["pages", "api", "data", "ai", "services", "deploy", "modules"];
function sortBoxes(b: MapBox[]): MapBox[] {
  return [...b].sort((x, y) => LANE_ORDER.indexOf(x.lane) - LANE_ORDER.indexOf(y.lane) || x.label.localeCompare(y.label));
}
