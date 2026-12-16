import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildMap, nextRoute, routeMatches, type BuildMap } from "../src/index.ts";

const fx = (name: string) => path.resolve(import.meta.dirname, "../../../fixtures", name);
const labels = (m: BuildMap, lane: string) => m.boxes.filter((b) => b.lane === lane).map((b) => b.label).sort();
const edge = (m: BuildMap, from: string, to: string) => {
  const f = m.boxes.find((b) => b.label === from)?.id;
  const t = m.boxes.find((b) => b.label === to)?.id;
  return m.edges.some((e) => e.from === f && e.to === t);
};

describe("Build Map: Next.js", async () => {
  const m = await buildMap(fx("next-rag"));
  it("finds pages, route handlers with their methods, tables, AI and deploy", () => {
    expect(m.coverage).toBe("full");
    expect(m.frameworks).toEqual(["drizzle", "nextjs"]);
    expect(labels(m, "pages")).toEqual(["/", "/about"]);
    expect(labels(m, "api")).toEqual(["GET /api/docs/[id]", "POST /api/ask"]);
    expect(labels(m, "data")).toEqual(["Postgres (Neon)", "chunks", "documents", "users"]);
    expect(labels(m, "ai")).toEqual(["Anthropic"]);
    expect(labels(m, "deploy")).toEqual(["Vercel"]);
  });
  it("connects pages to the routes they fetch, through components", () => {
    expect(edge(m, "/", "POST /api/ask")).toBe(true);
    expect(edge(m, "/", "GET /api/docs/[id]")).toBe(true);
    expect(edge(m, "/about", "POST /api/ask")).toBe(false);
  });
  it("connects routes to the tables and LLMs they reach through imports", () => {
    expect(edge(m, "POST /api/ask", "Anthropic")).toBe(true);
    expect(edge(m, "POST /api/ask", "chunks")).toBe(true);
    expect(edge(m, "GET /api/docs/[id]", "documents")).toBe(true);
    expect(edge(m, "GET /api/docs/[id]", "chunks")).toBe(false);
    expect(edge(m, "GET /api/docs/[id]", "Anthropic")).toBe(false);
    expect(m.edges.some((e) => e.to === "table:users")).toBe(false);
  });
});

describe("Build Map: FastAPI", async () => {
  const m = await buildMap(fx("fastapi-rag"));
  it("resolves router prefixes and include_router prefixes", () => {
    expect(m.frameworks).toEqual(["fastapi", "sqlalchemy"]);
    expect(labels(m, "api")).toEqual(["GET /health", "GET /v1/docs/{doc_id}", "POST /ask", "POST,PUT /v1/docs/{doc_id}/reindex"]);
  });
  it("connects routes to models, the database and the LLM", () => {
    expect(edge(m, "GET /v1/docs/{doc_id}", "documents")).toBe(true);
    expect(edge(m, "GET /v1/docs/{doc_id}", "Postgres")).toBe(true);
    expect(edge(m, "POST /ask", "Anthropic")).toBe(true);
    expect(edge(m, "POST /ask", "documents")).toBe(false);
    expect(edge(m, "GET /health", "Anthropic")).toBe(false);
  });
  it("points each route at its handler", () => {
    const b = m.boxes.find((x) => x.label === "POST /ask")!;
    expect(b).toMatchObject({ file: "app/routers/ask.py", line: 7, detail: "FastAPI route → ask()" });
  });
});

describe("Build Map: Express and Flask", async () => {
  it("applies app.use mount prefixes", async () => {
    const m = await buildMap(fx("express-api"));
    expect(labels(m, "api")).toEqual(["GET /api/users", "GET /health", "POST /api/users/:id/charge"]);
    expect(edge(m, "GET /health", "Stripe")).toBe(false);
  });
  it("shows res.render routes as pages, static folders, and Mongoose models", async () => {
    const m = await buildMap(fx("express-api"));
    expect(labels(m, "pages")).toEqual(["/", "public/"]);
    expect(m.boxes.find((b) => b.id === "page:/")!.detail).toBe("Express page renders home");
    expect(m.boxes.find((b) => b.id === "table:User")!.detail).toBe("Collection (Mongoose model User)");
    expect(edge(m, "/", "User")).toBe(true);
  });
  it("reads Flask routes, methods and blueprint prefixes", async () => {
    const m = await buildMap(fx("flask-app"));
    // register_blueprint(url_prefix=) replaces the Blueprint's own url_prefix, as in Flask.
    expect(labels(m, "api")).toEqual(["GET /health", "GET,POST /api"]);
  });
  it("shows render_template views as pages and Flask-SQLAlchemy models as tables", async () => {
    const m = await buildMap(fx("flask-app"));
    expect(labels(m, "pages")).toEqual(["/", "static/"]);
    expect(m.boxes.find((b) => b.id === "page:/")!.detail).toBe("Flask page → index() renders index.html");
    expect(labels(m, "data")).toEqual(["note", "user_profile"]);
    expect(edge(m, "/", "note")).toBe(true);
  });
});

describe("Build Map: unknown projects", () => {
  it("falls back to an honest, labelled folder map", async () => {
    const m = await buildMap(fx("plain-lib"));
    expect(m.coverage).toBe("partial");
    expect(m.notes.join(" ")).toMatch(/folder-level map/);
    expect(labels(m, "modules")).toEqual(["src/", "src/util/"]);
  });
});

describe("routing helpers", () => {
  it("maps Next.js files to URLs", () => {
    expect(nextRoute("app/page.tsx")).toEqual({ kind: "page", path: "/" });
    expect(nextRoute("src/app/(shop)/cart/[id]/page.tsx")).toEqual({ kind: "page", path: "/cart/[id]" });
    expect(nextRoute("app/api/x/route.ts")).toEqual({ kind: "api", path: "/api/x" });
    expect(nextRoute("pages/api/hello.ts")).toEqual({ kind: "api", path: "/api/hello", pagesApi: true });
    expect(nextRoute("pages/_app.tsx")).toBeNull();
    expect(nextRoute("lib/x.ts")).toBeNull();
  });
  it("matches fetched URLs against route params", () => {
    expect(routeMatches("/api/docs/[id]", "/api/docs/42")).toBe(true);
    expect(routeMatches("/docs/{doc_id}", "/docs/7")).toBe(true);
    expect(routeMatches("/api/users/:id", "/api/users/:param")).toBe(true);
    expect(routeMatches("/api/ask", "/api/asks")).toBe(false);
  });
});
