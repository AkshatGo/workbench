import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openKeyStore, type Approver, type CardAnswer, type StepCard } from "@workbench/core";
import { addToExample, applyTheme, contrast, deploy, designLint, Infra, parseEnv, shipCheck, THEMES, themeCss, themePairs, writeLocalEnv, type Fetch } from "../src/index.ts";

const FIXTURES = path.resolve(import.meta.dirname, "../../../fixtures");

function repoFrom(fixture: string, extra: Record<string, string> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "wb-infra-"));
  cpSync(path.join(FIXTURES, fixture), dir, { recursive: true });
  for (const [f, b] of Object.entries(extra)) {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), b);
  }
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  git("config", "user.name", "t");
  git("config", "user.email", "t@t");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  return { dir, git };
}

/** A fake GitHub, Neon and Vercel: routes by method and path, records every call. */
function fakeCloud(bareRepo: string) {
  const calls: { method: string; url: string; body?: unknown; auth?: string }[] = [];
  const hostEnv: string[] = [];
  let polls = 0;
  const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
  const fetch: Fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body, auth: init.headers?.Authorization });
    const token = init.headers?.Authorization?.replace("Bearer ", "");
    if (token === "bad-token") return json(401, { message: "Bad credentials" });
    const u = new URL(url);
    const route = `${method} ${u.host}${u.pathname}`;
    if (route === "GET api.github.com/user") return json(200, { login: "dev" });
    if (route === "POST api.github.com/user/repos") return json(201, { id: 7, full_name: `dev/${body.name}`, html_url: `https://github.com/dev/${body.name}`, clone_url: bareRepo });
    if (route === "GET console.neon.tech/api/v2/users/me") return json(200, { id: "u1", email: "dev@example.com" });
    if (route === "POST console.neon.tech/api/v2/projects") return json(201, { project: { id: "proj-1", name: body.project.name, region_id: body.project.region_id }, connection_uris: [{ connection_uri: "postgresql://app:s3cr3t-pass@ep-1.neon.tech/neondb?sslmode=require" }] });
    if (route === "GET console.neon.tech/api/v2/projects/proj-1") return json(200, { project: { compute_time_seconds: 90 * 3600, synthetic_storage_size: 200 * 1024 ** 2, data_transfer_bytes: 0 } });
    if (route === "GET api.vercel.com/v2/user") return json(200, { user: { username: "dev" } });
    if (route === "POST api.vercel.com/v11/projects") return json(200, { id: "prj_1", name: body.name });
    if (route === "GET api.vercel.com/v10/projects/prj_1/env") return json(200, { envs: hostEnv.map((key) => ({ key, target: ["production", "preview"] })) });
    if (route === "POST api.vercel.com/v10/projects/prj_1/env") {
      for (const v of body) hostEnv.push(v.key);
      return json(201, { created: body, failed: [] });
    }
    if (route === "GET api.vercel.com/v7/deployments") return json(200, { deployments: [{}, {}], pagination: {} });
    if (route === "POST api.vercel.com/v13/deployments") return json(200, { id: "dpl_1", url: "app-abc.vercel.app", readyState: "QUEUED" });
    if (route === "GET api.vercel.com/v13/deployments/dpl_1") return json(200, { id: "dpl_1", url: "app-abc.vercel.app", readyState: ++polls < 2 ? "BUILDING" : "READY" });
    if (route === "GET api.render.com/v1/owners") return json(200, [{ owner: { id: "tea-1", name: "dev", email: "dev@example.com", type: "user" }, cursor: "c" }]);
    if (route === "POST api.render.com/v1/services") {
      for (const v of body.envVars) hostEnv.push(v.key);
      return json(201, { service: { id: "srv-1", name: body.name, dashboardUrl: "https://dashboard.render.com/web/srv-1", serviceDetails: { url: `https://${body.name}.onrender.com` } }, deployId: "dep-0" });
    }
    if (route === "GET api.render.com/v1/services/srv-1/env-vars") return json(200, hostEnv.map((key) => ({ envVar: { key, value: "x" }, cursor: key })));
    if (method === "PUT" && u.host === "api.render.com" && u.pathname.startsWith("/v1/services/srv-1/env-vars/")) {
      hostEnv.push(decodeURIComponent(u.pathname.split("/").pop()!));
      return json(200, { key: u.pathname.split("/").pop(), value: body.value });
    }
    if (route === "POST api.render.com/v1/services/srv-1/deploys") return json(201, { id: "dep-1", status: "created" });
    if (route === "GET api.render.com/v1/services/srv-1/deploys/dep-1") return json(200, { id: "dep-1", status: ++polls < 2 ? "build_in_progress" : "live" });
    return json(404, { message: `no route ${route}` });
  };
  return { fetch, calls, hostEnv };
}

class Answers implements Approver {
  seen: StepCard[] = [];
  constructor(private pick: (c: StepCard) => CardAnswer = () => ({ kind: "accept" })) {}
  async review(card: StepCard) {
    this.seen.push(card);
    return this.pick(card);
  }
}

async function setup(fixture = "next-rag", extra: Record<string, string> = {}, approver = new Answers()) {
  const r = repoFrom(fixture, extra);
  const bareParent = mkdtempSync(path.join(tmpdir(), "wb-bare-"));
  const bare = path.join(bareParent, "github.com", "dev", "next-rag.git");
  mkdirSync(bare, { recursive: true });
  execFileSync("git", ["init", "-q", "--bare", bare]);
  // A real remote is a URL; on Windows the local stand-in needs forward slashes to look like one.
  const cloud = fakeCloud(bare.replace(/\\/g, "/"));
  const keys = await openKeyStore({ dir: mkdtempSync(path.join(tmpdir(), "wb-keys-")), forceFile: true });
  const infra = new Infra({ root: r.dir, keys, approver, fetch: cloud.fetch });
  return { ...r, cloud, keys, infra, approver, bare };
}

describe("connecting accounts", () => {
  it("checks a token with the provider before keeping it, and never echoes it in errors", async () => {
    const { infra, keys } = await setup();
    expect(await infra.connect("github", "ghp_good")).toEqual({ name: "dev" });
    expect(await keys.get("token:github")).toBe("ghp_good");
    const err = (await infra.connect("neon", "bad-token").catch((e: Error) => e)) as Error;
    expect(err.message).toMatch(/401 \(the token was rejected/);
    expect(err.message).not.toContain("bad-token");
    expect(await keys.get("token:neon")).toBeNull();
    await expect(infra.connect("auth", "x")).rejects.toThrow(/needs no token/);
  });
});

describe("provisioning", () => {
  it("proposes the steps this project needs, in order, without values on any card", async () => {
    const { infra } = await setup("next-rag", { "src/auth.ts": "export const secret = process.env.AUTH_SECRET;\nexport const id = process.env.AUTH_GITHUB_ID;\n" });
    const plans = await infra.plans();
    expect(plans.map((p) => p.id)).toEqual(["github:create-repo", "neon:create-database", "auth:secret"]);
    const authPlan = plans.find((p) => p.id === "auth:secret")!;
    expect(authPlan.manual?.map((m) => m.key)).toEqual(["AUTH_GITHUB_ID"]);
  });

  it("runs accepted steps: repo, database, secret, host project, env on the host", async () => {
    const { infra, cloud, dir, git, approver, bare } = await setup("next-rag", { "src/auth.ts": "export const s = process.env.AUTH_SECRET;\n" });
    for (const id of ["github", "neon", "vercel"] as const) await infra.connect(id, `tok-${id}`);
    const results = await infra.provision();
    expect(results.map((r) => [r.plan.id, r.ok])).toEqual([
      ["github:create-repo", true],
      ["neon:create-database", true],
      ["auth:secret", true],
      ["vercel:create-project", true],
      ["vercel:sync-env", true],
    ]);
    // Every step was a high-risk Provision card, and no card showed a secret value.
    expect(approver.seen.every((c) => c.tool === "Provision" && c.risk === "high")).toBe(true);
    expect(JSON.stringify(approver.seen)).not.toContain("s3cr3t-pass");
    // The repo exists and main was pushed without the token in the URL or config.
    expect(git("remote", "get-url", "origin").trim()).toBe(bare.replace(/\\/g, "/"));
    expect(execFileSync("git", ["--git-dir", bare, "rev-parse", "main"], { encoding: "utf8" }).trim()).toBe(git("rev-parse", "HEAD~2").trim());
    expect(readFileSync(path.join(dir, ".git/config"), "utf8")).not.toContain("tok-github");
    // Values live in .env.local (gitignored, owner-only); names in .env.example, committed as a step.
    const local = parseEnv(readFileSync(path.join(dir, ".env.local"), "utf8"));
    expect(local.DATABASE_URL).toContain("neon.tech");
    expect(local.AUTH_SECRET).toMatch(/^[\w-]{43}$/);
    expect(readFileSync(path.join(dir, ".env.example"), "utf8")).toBe("DATABASE_URL=\nAUTH_SECRET=\n");
    expect(git("check-ignore", ".env.local").trim()).toBe(".env.local");
    expect(git("status", "--porcelain")).toBe("");
    expect(git("log", "--format=%s")).toMatch(/Infra: Create a Neon Postgres database/);
    if (process.platform !== "win32") expect((statSync(path.join(dir, ".env.local")).mode & 0o777).toString(8)).toBe("600");
    // The host got the values the code reads, encrypted.
    const envPost = cloud.calls.find((c) => c.method === "POST" && c.url.includes("/env"))!;
    expect(envPost.body).toEqual(expect.arrayContaining([expect.objectContaining({ key: "DATABASE_URL", type: "encrypted", target: ["production", "preview"] })]));
    expect(cloud.hostEnv.sort()).toEqual(["AUTH_SECRET", "DATABASE_URL"]);
    // Nothing left to do.
    expect((await infra.plans()).map((p) => p.id)).toEqual([]);
    const status = await infra.status();
    expect(status.env).toEqual([
      { key: "ANTHROPIC_API_KEY", local: false, host: false },
      { key: "AUTH_SECRET", local: true, host: true },
      { key: "DATABASE_URL", local: true, host: true },
    ]);
  });

  it("does nothing in the cloud for a rejected step, and lets the developer rename before accepting", async () => {
    const approver = new Answers((c) => (c.title.startsWith("Create private GitHub") ? { kind: "reject" } : { kind: "edit", input: { name: "my-db", region_id: "aws-us-east-2" } }));
    const { infra, cloud } = await setup("next-rag", {}, approver);
    for (const id of ["github", "neon"] as const) await infra.connect(id, `tok-${id}`);
    const results = await infra.provision(["github:create-repo", "neon:create-database"]);
    expect(results.map((r) => r.ok)).toEqual([false, true]);
    expect(cloud.calls.some((c) => c.url.endsWith("/user/repos"))).toBe(false);
    expect(cloud.calls.find((c) => c.url.endsWith("/v2/projects"))!.body).toEqual({ project: { name: "my-db", region_id: "aws-us-east-2", pg_version: 17 } });
  });

  it("asks to connect an account instead of running without a token", async () => {
    const { infra, cloud } = await setup();
    const [r] = await infra.provision(["neon:create-database"]);
    expect(r).toMatchObject({ ok: false, summary: "Connect Neon Postgres first." });
    expect(cloud.calls).toEqual([]);
  });

  it("measures free-tier use", async () => {
    const { infra } = await setup();
    for (const id of ["github", "neon", "vercel"] as const) await infra.connect(id, `tok-${id}`);
    await infra.provision();
    const meters = await infra.meter();
    expect(meters.find((m) => m.label === "Neon compute")).toMatchObject({ used: 90, limit: 100, unit: "CU-hours" });
    expect(meters.find((m) => m.label === "Vercel deployments today")).toMatchObject({ used: 2, limit: 100 });
  });
});

describe("ship check and deploy", () => {
  it("fails on committed secrets and missing host env, and passes the rest", async () => {
    const { infra } = await setup("next-rag", { "src/config.ts": `export const key = "sk-ant-api03-${"a".repeat(40)}";\n` });
    const report = await shipCheck(infra, { quick: true });
    const by = Object.fromEntries(report.items.map((i) => [i.id, i]));
    expect(report.ready).toBe(false);
    expect(by.secrets).toMatchObject({ status: "fail" });
    expect(by.secrets!.detail).toContain("src/config.ts:1");
    expect(by.secrets!.detail).not.toContain("aaaa");
    expect(by.pushed!.status).toBe("warn");
    expect(by.env!.status).toBe("warn");
    expect(by["env-example"]!.detail).toContain("DATABASE_URL");
    expect(by.checks!.status).toBe("skip");
  });

  it("deploys a checked HEAD after the developer accepts the Deploy card, and waits until it is live", async () => {
    const { infra, approver, cloud } = await setup();
    for (const id of ["github", "neon", "vercel"] as const) await infra.connect(id, `tok-${id}`);
    await infra.provision();
    const report = await shipCheck(infra, { quick: true });
    const states: string[] = [];
    const r = await deploy(infra, { approver, report, pollMs: 1, onEvent: (e) => e.type === "state" && states.push(e.status.state) });
    expect(r).toMatchObject({ ok: true, url: "https://app-abc.vercel.app" });
    expect(states).toEqual(["QUEUED", "BUILDING", "READY"]);
    const card = approver.seen.at(-1)!;
    expect(card).toMatchObject({ tool: "Deploy", risk: "high" });
    expect(card.preview).toContain("No secrets in git");
    expect(cloud.calls.find((c) => c.url.endsWith("/v13/deployments"))!.body).toMatchObject({ target: "production", gitSource: { type: "github", org: "dev", repo: "next-rag", ref: "main" } });
  });

  it("does not deploy when the developer says no", async () => {
    const approver = new Answers((c) => (c.tool === "Deploy" ? { kind: "reject" } : { kind: "accept" }));
    const { infra, cloud } = await setup("next-rag", {}, approver);
    for (const id of ["github", "neon", "vercel"] as const) await infra.connect(id, `tok-${id}`);
    await infra.provision();
    expect(await deploy(infra, { approver, report: await shipCheck(infra, { quick: true }) })).toMatchObject({ ok: false, message: "Not deployed." });
    expect(cloud.calls.some((c) => c.url.includes("/v13/deployments"))).toBe(false);
  });
});

describe("Render", () => {
  it("hosts a Flask app on Render: one service card with build and start commands, env sent with it, then deploys", async () => {
    const skipDb = new Answers((c) => (c.title.includes("Neon") ? { kind: "reject" } : { kind: "accept" }));
    const { dir, infra, approver, cloud } = await setup("flask-app", { "requirements.txt": "flask\nflask-sqlalchemy\n", "app.py": readFileSync(path.join(FIXTURES, "flask-app/app.py"), "utf8") + '\nimport os\nKEY = os.environ["OPENAI_API_KEY"]\n' }, skipDb);
    writeFileSync(path.join(dir, ".env"), "OPENAI_API_KEY=sk-local-value\n");
    for (const id of ["github", "render"] as const) await infra.connect(id, `tok-${id}`);
    const status = await infra.status();
    expect(status.host).toBe("render");
    // Flask-SQLAlchemy means a database step too; this developer skips it.
    expect(status.plans.map((p) => p.id)).toEqual(["github:create-repo", "neon:create-database"]);
    const results = await infra.provision();
    expect(results.map((r) => [r.plan.id, r.ok])).toEqual([["github:create-repo", true], ["neon:create-database", false], ["render:create-service", true]]);
    const card = approver.seen.find((c) => c.title.startsWith("Create Render"))!;
    expect(card).toMatchObject({ tool: "Provision", risk: "high" });
    expect(card.preview).toContain("gunicorn app:app");
    expect(card.preview).toContain("gunicorn"); // not in requirements.txt: the card says to add it
    expect(JSON.stringify(approver.seen)).not.toContain("sk-local-value");
    const create = cloud.calls.find((c) => c.url.endsWith("/v1/services") && c.method === "POST")!.body as Record<string, any>;
    expect(create.repo).toBe("https://github.com/dev/next-rag"); // the fake GitHub's remote
    expect(create).toMatchObject({ type: "web_service", ownerId: "tea-1", branch: "main", serviceDetails: { runtime: "python", plan: "free", region: "singapore", envSpecificDetails: { buildCommand: "pip install -r requirements.txt", startCommand: "gunicorn app:app" } } });
    expect(create.envVars).toEqual([{ key: "OPENAI_API_KEY", value: "sk-local-value" }]);
    expect((await infra.status()).env.find((e) => e.key === "OPENAI_API_KEY")).toMatchObject({ local: true, host: true });

    const states: string[] = [];
    const r = await deploy(infra, { approver, report: await shipCheck(infra, { quick: true }), pollMs: 1, onEvent: (e) => e.type === "state" && states.push(e.status.state) });
    expect(r).toMatchObject({ ok: true, url: `https://${create.name}.onrender.com` });
    expect(states).toEqual(["QUEUED", "BUILDING", "READY"]);
  });

  it("lets the developer pick the host before one is linked, and refuses to move a linked app", async () => {
    const { infra } = await setup("next-rag", { "package.json": JSON.stringify({ name: "next-rag", scripts: { build: "next build", start: "next start" }, dependencies: { next: "16.0.0" } }) });
    expect((await infra.status()).host).toBe("vercel");
    await infra.setHost("render");
    expect((await infra.status())).toMatchObject({ host: "render", hostChosen: true });
    await infra.connect("github", "tok-github");
    await infra.connect("render", "tok-render");
    await infra.provision();
    await expect(infra.setHost("vercel")).rejects.toThrow(/already deploys to Render/);
  });
});

describe("env files", () => {
  it("keeps other lines, quotes values safely, and lists only names in .env.example", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "wb-env-"));
    writeFileSync(path.join(dir, ".env.local"), "# mine\nKEEP=1\nDATABASE_URL=old\n");
    writeLocalEnv(dir, ".env.local", { DATABASE_URL: 'post"gres', NEW: "a b\nc" });
    expect(readFileSync(path.join(dir, ".env.local"), "utf8")).toBe('# mine\nKEEP=1\nDATABASE_URL="post\\"gres"\nNEW="a b\\nc"\n');
    expect(parseEnv(readFileSync(path.join(dir, ".env.local"), "utf8"))).toEqual({ KEEP: "1", DATABASE_URL: 'post"gres', NEW: "a b\nc" });
    expect(addToExample(dir, ["A", "B"])).toBe(true);
    expect(addToExample(dir, ["A"])).toBe(false);
    expect(readFileSync(path.join(dir, ".env.example"), "utf8")).toBe("A=\nB=\n");
  });
});

describe("design", () => {
  it("flags the generic look and accessibility mistakes, with a reason each", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "wb-design-"));
    mkdirSync(path.join(dir, "app"));
    writeFileSync(path.join(dir, "app/page.tsx"), [
      'import { Inter } from "next/font/google";',
      'export default function P() { return (<main className="bg-gradient-to-r from-indigo-500 to-purple-600">',
      "  <h1>🚀 Welcome</h1>",
      '  <p className="text-gray-400">Lorem ipsum dolor</p>',
      '  <img src="/hero.png" />',
      '  <button className="outline-none bg-indigo-600">Go</button><a className="text-indigo-600">x</a><b className="border-indigo-500" />',
      "</main>); }",
    ].join("\n"));
    writeFileSync(path.join(dir, "app/globals.css"), ".muted { color: #999999; background: #ffffff; }\n");
    const rules = designLint(dir).map((f) => f.rule).sort();
    expect(rules).toEqual(["ai-gradient", "contrast", "contrast", "default-font", "default-palette", "emoji-heading", "focus-hidden", "img-alt", "placeholder"]);
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21);
  });

  it("ships three themes whose text pairs all pass WCAG AA, light and dark", () => {
    expect(THEMES.map((t) => t.id)).toEqual(["drafting", "ledger", "signal"]);
    for (const t of THEMES)
      for (const mode of [t.light, t.dark])
        for (const pair of themePairs(mode)) expect(pair.ratio, `${t.id} ${pair.name}`).toBeGreaterThanOrEqual(4.5);
    const css = themeCss(THEMES[1]!);
    expect(css).toContain("--accent-text: #ffffff;");
    expect(css).toContain("@theme inline");
    expect(css).toContain("family=Fraunces");
  });

  it("applies a theme through a card and a checkpoint", async () => {
    const { dir, git } = repoFrom("next-rag");
    const approver = new Answers();
    const r = await applyTheme(dir, "ledger", approver);
    expect(r).toMatchObject({ ok: true, path: "src/app/theme.css" });
    expect(approver.seen[0]!.title).toContain("src/app/theme.css");
    expect(existsSync(path.join(dir, "src/app/theme.css"))).toBe(true);
    expect(git("log", "-1", "--format=%s").trim()).toBe("Theme: Ledger");
  });
});
