/** What one source file contributes to the map. Language-neutral. */
export interface ImportFact {
  /** Module specifier as written: "./db", "@/lib/ai", "app.models", ".models". */
  source: string;
  /** Names imported, "*" for namespace/whole-module imports. */
  names: string[];
  line: number;
}

export interface RouteFact {
  method: string;
  path: string;
  line: number;
  /** Variable the route hangs off (app, router, bp), for prefix resolution. */
  owner?: string;
  /** Function that handles it, when named. */
  handler?: string;
  /** Template the handler renders (Flask render_template, Express res.render): a server-rendered page. */
  view?: string;
}

export interface MountFact {
  /** Router variable or imported name being mounted. */
  target: string;
  prefix: string;
}

export interface FileFacts {
  file: string;
  lang: "javascript" | "python";
  imports: ImportFact[];
  exports: string[];
  routes: RouteFact[];
  /** var -> prefix declared on the router itself (APIRouter(prefix=), Blueprint(url_prefix=)). */
  routerPrefixes: Record<string, string>;
  /** app.use("/x", router), app.include_router(router, prefix=), app.register_blueprint(bp, url_prefix=). */
  mounts: MountFact[];
  tables: { name: string; symbol: string; line: number; orm?: string }[];
  /** Folders served as static files (express.static("public"), Flask static_folder). */
  statics: { dir: string; line: number }[];
  fetches: { url: string; line: number }[];
  env: string[];
  /** Well-known SDK modules this file imports. */
  sdkModules: string[];
  /** Framework app objects created here, e.g. FastAPI(), Flask(), express(). */
  apps: { kind: "fastapi" | "flask" | "express"; symbol: string }[];
}

export function emptyFacts(file: string, lang: "javascript" | "python"): FileFacts {
  return { file, lang, imports: [], exports: [], routes: [], routerPrefixes: {}, mounts: [], tables: [], statics: [], fetches: [], env: [], sdkModules: [], apps: [] };
}
