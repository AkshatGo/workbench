import type { AccountStatus, AgentStatus, CardAnswer, CrashReport, DesignFinding, DoctorItem, DoctorReport, UpdateStatus, Finding, InfraStatus, Meter, ProviderId, QuarantineResult, ScanResult, Settings, ShipItem, ShipReport, StepCard, TimelineItem, UiEvent, WorkbenchApi } from "../shared/api.ts";
import { DEFAULT_SETTINGS } from "../shared/api.ts";
import mock from "./mock-data.json";
import { mockCoach, mockSetHost } from "./mock-coach.ts";

declare global {
  interface Window {
    wb?: WorkbenchApi;
  }
}

/**
 * In the desktop app, `window.wb` comes from the preload bridge. In a plain
 * browser (UI preview, tests, screenshots) a mock with a sample Next.js RAG
 * project stands in, and its agent proposes two scripted steps.
 */
export function mockApi(): WorkbenchApi {
  const listeners = new Set<(e: UiEvent) => void>();
  const emit = (e: UiEvent) => listeners.forEach((l) => l(e));
  let settings: Settings = { ...DEFAULT_SETTINGS, recent: ["/home/dev/next-rag", "/home/dev/fastapi-rag"] };
  let owners: string[] = ["src/db/schema.ts"];
  let timeline: TimelineItem[] = [
    { sha: "3f9c2a71d0e4b8c6a5f1e2d3c4b5a6978877aa01", title: "Workbench: add documents table", date: "2026-12-16T10:12:00+05:30", stepId: "s0" },
  ];
  // Preview hooks for screenshots: #open opens the sample project, #run starts a session, #ink switches theme.
  const hash = typeof location !== "undefined" ? location.hash : "";
  let open = hash.includes("open");
  if (hash.includes("ink")) settings = { ...settings, theme: "ink" };
  if (hash.includes("pilot")) settings = { ...settings, mode: "pilot" };
  let waiting: ((a: CardAnswer) => void) | null = null;
  // The preview paces itself like the real app; under tests it runs five times faster.
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, import.meta.env?.MODE === "test" ? ms / 5 : ms));

  const card = (over: Partial<StepCard>): StepCard => ({
    id: Math.random().toString(16).slice(2, 10),
    title: "",
    what: "",
    tool: "Edit",
    risk: "low",
    reason: "changes a file",
    files: [],
    status: "pending",
    createdAt: new Date().toISOString(),
    ...over,
  });

  const steps: StepCard[] = [
    card({
      title: "Edit src/app/api/ask/route.ts",
      what: "Reject empty questions with a 400 before calling the model",
      files: ["src/app/api/ask/route.ts"],
      proposed: '  const { q } = await req.json();\n  if (typeof q !== "string" || q.trim() === "") {\n    return NextResponse.json({ error: "Ask a question first." }, { status: 400 });\n  }\n  return NextResponse.json({ answer: await answer(q) });',
      preview: [
        "--- a/src/app/api/ask/route.ts",
        "+++ b/src/app/api/ask/route.ts",
        "@@ -3,6 +3,9 @@",
        " ",
        " export async function POST(req: Request) {",
        "   const { q } = await req.json();",
        '+  if (typeof q !== "string" || q.trim() === "") {',
        '+    return NextResponse.json({ error: "Ask a question first." }, { status: 400 });',
        "+  }",
        "   return NextResponse.json({ answer: await answer(q) });",
        " }",
      ].join("\n"),
    }),
    card({
      title: "Edit src/lib/rag.ts",
      what: "Tell the model to say so when the documents do not contain the answer",
      files: ["src/lib/rag.ts"],
      keyStep: "prompt",
      question: "What should the model do when the input is off-topic or empty?",
      preview: [
        "--- a/src/lib/rag.ts",
        "+++ b/src/lib/rag.ts",
        "@@ -8,5 +8,7 @@",
        " export async function answer(q: string) {",
        "   const ctx = await db.select().from(chunks).limit(5);",
        '-  const msg = await client.messages.create({ model: "claude-haiku-5-5", max_tokens: 500, messages: [{ role: "user", content: q + JSON.stringify(ctx) }] });',
        '+  const system = "Answer only from the documents. If they do not contain the answer, say so.";',
        '+  const msg = await client.messages.create({ model: "claude-haiku-5-5", max_tokens: 500, system, messages: [{ role: "user", content: q + JSON.stringify(ctx) }] });',
        "   void documents;",
      ].join("\n"),
    }),
  ];

  // Cleanup findings for the sample project, in the shape the real scan returns.
  const F = (id: string, f: Omit<Finding, "id">): Finding => ({ id, ...f });
  let findings: Finding[] = [
    F("a1f0c9e2b7d4", { kind: "ai-leftover", title: "src/lib/rag-v2.ts was created by the agent and nothing uses it", file: "src/lib/rag-v2.ts", evidence: "A Workbench step added this file, and no import or entry point reaches it now. It is likely an abandoned attempt. It is also a copy of code in src/lib/rag.ts.", confidence: "high", caution: "If you meant to wire it in later, reject this and Workbench will not ask again.", fix: { type: "delete-file", path: "src/lib/rag-v2.ts" }, source: "workbench", agentMade: true }),
    F("b2e19d03c4a5", { kind: "ai-leftover", title: "src/app/api/ask/route_old.ts looks like an abandoned attempt", file: "src/app/api/ask/route_old.ts", evidence: 'The name ends in "_old" and nothing imports it.', confidence: "high", fix: { type: "delete-file", path: "src/app/api/ask/route_old.ts" }, source: "workbench" }),
    F("c3d28e14d5b6", { kind: "unused-dependency", title: "axios is installed but never imported", file: "package.json", line: 18, evidence: "Listed in dependencies of package.json; no source file imports it.", confidence: "high", caution: "Packages used only from a config file, a CLI command or at run time can look unused.", fix: { type: "remove-dependency", manifest: "package.json", name: "axios" }, source: "knip" }),
    F("d4c37f25e6c7", { kind: "missing-dependency", title: "zod is imported but not in package.json", file: "src/app/api/ask/route.ts", line: 2, evidence: "It works now only because something else installed it. A fresh install can break.", confidence: "high", source: "knip" }),
    F("e5b4a036f7d8", { kind: "debug-print", title: "Debug output in src/lib/rag.ts:11", file: "src/lib/rag.ts", line: 11, evidence: "`console.log(\"ctx\", ctx);` prints from app code, which clutters logs and can leak data.", confidence: "high", caution: "If this output is intentional, use a logger instead so it can be turned off.", fix: { type: "remove-lines", path: "src/lib/rag.ts", start: 11, end: 11, expect: "" }, source: "workbench" }),
    F("f6a5b147a8e9", { kind: "commented-code", title: "6 lines of commented-out code in src/db/schema.ts", file: "src/db/schema.ts", line: 14, evidence: "Git already remembers old code; commented copies go stale and confuse readers.", confidence: "high", fix: { type: "remove-lines", path: "src/db/schema.ts", start: 14, end: 19, expect: "" }, source: "workbench", owned: true }),
    F("a7f6c258b9fa", { kind: "stub", title: "Unfinished stub in src/lib/embed.ts:7", file: "src/lib/embed.ts", line: 7, evidence: "`// TODO: implement` is a placeholder, so this code does nothing useful yet.", confidence: "medium", caution: "Finish it or delete the function; Workbench does not guess which.", source: "workbench" }),
    F("b8e7d369cafb", { kind: "unused-export", title: "chunkText is exported but nothing imports it", file: "src/lib/embed.ts", line: 3, evidence: "Exported from src/lib/embed.ts; no other file imports chunkText.", confidence: "medium", caution: "Public APIs of a library, or names used by a framework convention, are exported on purpose.", fix: { type: "unexport", path: "src/lib/embed.ts", line: 3, expect: "" }, source: "knip" }),
    F("c9d8e47adb0c", { kind: "unused-env", title: "PINECONE_KEY is in .env.example but no code reads it", file: ".env.example", line: 4, evidence: "No source or deploy config mentions PINECONE_KEY. New developers will still be asked to set it.", confidence: "medium", caution: "Variables read by a library or a hosting platform directly (not by your code) look unused.", fix: { type: "remove-lines", path: ".env.example", start: 4, end: 4, expect: "" }, source: "workbench" }),
  ];
  const scanResult = (): ScanResult => ({ root: "/home/dev/next-rag", findings, junkCount: findings.filter((f) => f.confidence !== "low").length, skipped: [], ms: 612 });

  // Infra for the sample project: GitHub connected and the repo made; Neon and Vercel still to do.
  const P = (id: ProviderId, name: string, kind: "repo" | "database" | "auth" | "hosting", freeTier: string, token = true) => ({ id, name, kind, freeTier, ...(token ? { token: { url: "https://example.com", scopes: "" } } : {}) });
  const connected = new Set<ProviderId>(["github", "auth"]);
  if (hash.includes("deployed")) ["neon", "vercel"].forEach((p) => connected.add(p as ProviderId));
  let resources: InfraStatus["resources"] = [{ provider: "github", kind: "repo", id: "1", name: "dev/next-rag", url: "https://github.com/dev/next-rag" }];
  const envState = { DATABASE_URL: { local: false, host: null as boolean | null }, ANTHROPIC_API_KEY: { local: true, host: null as boolean | null } };
  const planList = (): InfraStatus["plans"] => {
    const out: InfraStatus["plans"] = [];
    const base = { creates: [], env: [], envTargets: [], cost: "Free.", undo: "", input: {} };
    if (!resources.some((r) => r.provider === "neon")) out.push({ ...base, id: "neon:create-database", provider: "neon", action: "create-database", title: "Create a Neon Postgres database for next-rag", what: "Create a Neon project in aws-ap-southeast-1 (Singapore), and put its connection string in DATABASE_URL.", creates: ["Neon project next-rag (aws-ap-southeast-1, Postgres 17)"], env: ["DATABASE_URL"], envTargets: ["local", "host"], cost: "Free plan. Workbench warns at 80% of the monthly compute and storage.", undo: "Delete the project in the Neon console; Neon keeps it recoverable for 7 days." });
    if (host === "render") {
      if (!resources.some((r) => r.provider === "render")) out.push({ ...base, id: "render:create-service", provider: "render", action: "create-service", title: "Create Render web service next-rag", what: "Create a free Render web service in Singapore from dev/next-rag. Pushes to main will deploy.", creates: ["Render web service next-rag (free, singapore)"], cost: "Free: 750 instance hours a month; sleeps after 15 minutes idle.", undo: "Delete the service in its Render settings.", details: [{ label: "build", value: "npm ci && npm run build" }, { label: "start", value: "npm start" }] });
      return out;
    }
    if (!resources.some((r) => r.provider === "vercel")) out.push({ ...base, id: "vercel:create-project", provider: "vercel", action: "create-project", title: "Create Vercel project next-rag", what: "Create a Vercel project linked to dev/next-rag with the nextjs preset. Pushes to main will deploy.", creates: ["Vercel project next-rag"], cost: "Hobby plan (free). Note: Hobby is for non-commercial use.", undo: "Delete the project in its Vercel settings." });
    else if (Object.values(envState).some((e) => e.local && e.host === false)) out.push({ ...base, id: "vercel:sync-env", provider: "vercel", action: "sync-env", title: "Set env vars on Vercel", what: "Copy them from your .env.local to the Vercel project, encrypted.", env: Object.entries(envState).filter(([, e]) => e.local && e.host === false).map(([k]) => k), envTargets: ["host"] });
    return out;
  };
  const infraStatus = (): InfraStatus => ({
    providers: [
      { info: P("github", "GitHub", "repo", "Unlimited private repositories."), connected: connected.has("github"), account: "dev" },
      { info: P("neon", "Neon Postgres", "database", "Free plan: 100 CU-hours and 1 GB storage per project each month."), connected: connected.has("neon"), account: connected.has("neon") ? "dev@example.com" : undefined },
      { info: P("auth", "Auth (Auth.js / sessions)", "auth", "Runs in your app; no service, no cost.", false), connected: true },
      { info: P("vercel", "Vercel", "hosting", "Hobby: 100 deployments a day, 100 GB transfer a month."), connected: connected.has("vercel"), account: connected.has("vercel") ? "dev" : undefined },
      { info: P("render", "Render", "hosting", "Free web services: 750 instance hours a month per workspace; they sleep after 15 minutes idle and take about a minute to wake."), connected: connected.has("render"), account: connected.has("render") ? "dev" : undefined },
    ],
    resources,
    env: Object.entries(envState).map(([key, e]) => ({ key, ...e })).sort((a, b) => a.key.localeCompare(b.key)),
    envFile: ".env.local",
    plans: planList(),
    host,
    hostChosen,
  });
  let host: "vercel" | "render" = "vercel";
  let hostChosen = false;
  if (hash.includes("deployed")) {
    resources = [...resources, { provider: "neon", kind: "database", id: "p", name: "next-rag", url: "https://console.neon.tech" }, { provider: "vercel", kind: "project", id: "prj", name: "next-rag" }, { provider: "vercel", kind: "deployment", id: "dpl", name: "3f9c2a7", url: "https://next-rag-dev.vercel.app" }];
    envState.DATABASE_URL = { local: true, host: true };
    envState.ANTHROPIC_API_KEY = { local: true, host: true };
  }
  const shipItems = (): ShipItem[] => {
    const env = infraStatus().env;
    const hostMissing = env.filter((e) => e.host === false).map((e) => e.key);
    const localMissing = env.filter((e) => !e.local).map((e) => e.key);
    return [
      { id: "secrets", title: "No secrets in git", status: "pass", detail: "42 tracked files checked." },
      { id: "pushed", title: "Code is on GitHub", status: "pass", detail: "main matches dev/next-rag." },
      hostMissing.length ? { id: "env", title: "Env vars set everywhere", status: "fail", detail: `Missing on the host: ${hostMissing.join(", ")}. The live app will fail where it reads them.`, fix: "Accept “Set env vars on Vercel” under Next steps on the Ship screen (or `wb provision`)." } : localMissing.length ? { id: "env", title: "Env vars set everywhere", status: "warn", detail: `Not set in .env.local: ${localMissing.join(", ")}.`, fix: "Provision them under Next steps on the Ship screen (or `wb provision`)." } : { id: "env", title: "Env vars set everywhere", status: env.some((e) => e.host === null) ? "warn" : "pass", detail: env.some((e) => e.host === null) ? "All set locally; no host to check yet." : "All 2 set locally and on the host." },
      { id: "env-example", title: ".env.example lists every key", status: "pass", detail: "2 keys listed." },
      { id: "install", title: "A fresh install works", status: "pass", detail: "package-lock.json committed; every import is declared." },
      { id: "leftovers", title: "No debug prints or unfinished stubs", status: "warn", detail: "1 debug print, 1 unfinished stub.", fix: "Open Cleanup to remove them safely." },
      { id: "design", title: "Accessible, not generic", status: "warn", detail: "1 accessibility problem (img-alt), 2 style warnings.", fix: "See Design lint below for each one and why it matters." },
      { id: "free-tier", title: "Room left on free tiers", status: connected.has("neon") ? "pass" : "skip", detail: connected.has("neon") ? "Neon compute 12.4/100 CU-hours this month; Vercel deployments today 3/100 today." : "No connected services to measure yet." },
      { id: "checks", title: "Tests and build pass", status: "pass", detail: "npm run typecheck 4.1s, npm run test 2.3s, npm run build 18.7s." },
    ];
  };
  const design: DesignFinding[] = [
    { rule: "img-alt", severity: "error", file: "src/app/page.tsx", line: 14, message: "Image without alt text.", fix: 'Describe the image in alt, or use alt="" if it is decoration.' },
    { rule: "ai-gradient", severity: "warn", file: "src/app/page.tsx", line: 6, message: "Indigo-to-purple gradient: the default look of generated apps.", fix: "Use one brand colour, flat, and save gradients for something that means something. A Workbench theme gives you a palette." },
    { rule: "default-font", severity: "warn", file: "src/app/layout.tsx", line: 2, message: "Only a default sans font (Inter, Arial or the system font).", fix: "Pair a display face for headings with a readable body face; every Workbench theme does." },
  ];
  let update: UpdateStatus = hash.includes("update") ? { state: "ready", version: "0.5.1" } : { state: "current", checkedAt: new Date().toISOString() };
  const signedIn = (plan: "free" | "pro"): AccountStatus => ({
    state: "signed-in",
    login: "dev-sample",
    plan,
    periodEnd: plan === "pro" ? "2027-01-16T00:00:00.000Z" : null,
    renews: plan === "pro",
    creditsUsd: plan === "pro" ? 7.42 : null,
    payments: { razorpay: true, stripe: true },
    offline: false,
  });
  let account: AccountStatus = hash.includes("plan-pro") ? signedIn("pro") : hash.includes("plan-free") ? signedIn("free") : { state: "signed-out", consentVersion: "2026-12-16" };
  const setAccount = (a: AccountStatus) => {
    account = a;
    emit({ type: "account", status: a });
    return a;
  };
  let crashes: CrashReport[] = [
    { id: "8f0c2a4e-1b7d-4c3a-9e2f-5a6b7c8d9e0f", at: "2026-12-16T15:41:07.000Z", version: "0.5.0", platform: "win32", arch: "x64", where: "renderer", message: "Cannot read properties of undefined (reading 'boxes')", stack: "TypeError: Cannot read properties of undefined (reading 'boxes')\n    at layoutMap (~/AppData/Local/Programs/Workbench/resources/app/dist/renderer/assets/index.js:1:20431)\n    at MapCanvas (~/AppData/Local/Programs/Workbench/resources/app/dist/renderer/assets/index.js:1:23880)", sent: false },
  ];
  // Toolchain doctor for the sample machine: Windows-like, packages not installed yet.
  const fixed = new Set<string>(hash.includes("healthy") ? ["js-deps", "git-longpaths", "uv"] : []);
  const doctorReport = (): DoctorReport => {
    const items: DoctorItem[] = [
      { id: "git", title: "git", status: "ok", detail: "git 2.47.1" },
      { id: "git-identity", title: "Your name on commits", status: "ok", detail: "Dev <dev@example.com>" },
      fixed.has("git-longpaths") ? { id: "git-longpaths", title: "Long file paths", status: "ok", detail: "git handles paths over 260 characters." } : { id: "git-longpaths", title: "Long file paths", status: "warn", detail: "Windows limits paths to 260 characters; deep node_modules and Python packages can fail to check out.", fix: { kind: "command", title: "Let git use long paths", what: "Sets core.longpaths in your global git config.", commands: [["git", "config", "--global", "core.longpaths", "true"]], cwd: "home" } },
      { id: "node", title: "Node.js", status: "ok", detail: "Node v22.12.0" },
      fixed.has("js-deps") ? { id: "js-deps", title: "JavaScript packages", status: "ok", detail: "Installed." } : { id: "js-deps", title: "JavaScript packages", status: "fail", detail: "node_modules is missing: nothing will run until packages are installed.", fix: { kind: "command", title: "Install packages (npm install)", what: "Installs this project's packages from its lockfile.", commands: [["npm", "install"]], cwd: "project" } },
      fixed.has("uv") ? { id: "uv", title: "uv", status: "ok", detail: "Installed." } : { id: "uv", title: "uv", status: "warn", detail: "uv is not installed. Python projects and Cleanup's Python checks need it.", fix: { kind: "command", title: "Install uv", what: "Install with winget (Windows' package manager). Restart Workbench afterwards so it sees the new PATH.", commands: [["winget", "install", "--id", "astral-sh.uv", "-e", "--accept-source-agreements", "--accept-package-agreements"]], cwd: "home" } },
    ];
    return { platform: "win32", items, ok: !items.some((i) => i.status === "fail"), blocked: false, ms: 140 };
  };

  /** Show one of Workbench's own cards in the step stack and wait for the answer. */
  const ownCard = async (over: Partial<StepCard>): Promise<CardAnswer> => {
    const c = card({ tool: "Provision", risk: "high", reason: "creates or changes resources in your cloud accounts", ...over });
    const a = await new Promise<CardAnswer>((resolve) => {
      waiting = resolve;
      emit({ type: "card", card: c });
    });
    emit({ type: "decided", card: { ...c, status: a.kind === "accept" || a.kind === "edit" ? "accepted" : a.kind === "self" ? "self" : "rejected" } });
    return a;
  };

  const coach = mockCoach(hash, emit, () => (open = true));
  const api: WorkbenchApi = {
    ...coach,
    async setHost(h) {
      const next = mockSetHost(infraStatus(), h);
      host = next.host;
      hostChosen = true;
      return infraStatus();
    },
    async pickProject() {
      open = true;
      return api.project();
    },
    async openProject() {
      open = true;
      return (await api.project())!;
    },
    async project() {
      return open ? { root: "/home/dev/next-rag", name: "next-rag", branch: "main", clean: true } : null;
    },
    async map() {
      if (!hash.includes("planned")) return mock.map as never;
      const planned = [
        { id: "planned:pages:/upload", lane: "pages", label: "/upload", detail: "Planned page", planned: true },
        { id: "planned:api:post /api/upload", lane: "api", label: "POST /api/upload", detail: "Planned route", planned: true },
        { id: "planned:data:slides", lane: "data", label: "slides", detail: "Planned table", planned: true },
      ];
      return { ...mock.map, boxes: [...mock.map.boxes, ...planned] } as never;
    },
    async readFile(rel) {
      const text = (mock.files as Record<string, string>)[rel] ?? "// (not in the preview data)";
      return { path: rel, text, truncated: false };
    },
    async agents(): Promise<AgentStatus[]> {
      return [
        { id: "claude-sdk", name: "Claude (Agent SDK, built in)", control: "tool", available: true },
        { id: "claude-code", name: "Claude Code", control: "tool+diff", available: true, version: "2.1" },
        { id: "codex", name: "Codex CLI", control: "diff", available: false, detail: "codex is not installed or not on PATH" },
        { id: "gemini", name: "Gemini CLI", control: "tool+diff", available: false, detail: "gemini is not installed or not on PATH" },
      ];
    },
    async startSession(s) {
      const id = "mock-session";
      void (async () => {
        emit({ type: "started", sessionId: id, agent: s.agent, mode: s.mode, task: s.task });
        await sleep(300);
        emit({ type: "text", text: "I'll validate the input on POST /ask first, then tighten the prompt so the model admits when the documents don't cover a question." });
        let cost = 0;
        for (const st of steps) {
          await sleep(400);
          const c = { ...st, id: Math.random().toString(16).slice(2, 10), createdAt: new Date().toISOString() };
          if (s.mode !== "pair") delete c.question;
          if (s.mode === "pilot" && c.risk === "low" && !owners.includes(c.files[0]!)) {
            c.status = "auto";
            emit({ type: "decided", card: c });
            continue;
          }
          emit({ type: "card", card: c });
          const a = await new Promise<CardAnswer>((r) => (waiting = r));
          c.status = a.kind === "accept" || a.kind === "edit" ? "accepted" : a.kind === "self" ? "self" : "rejected";
          emit({ type: "decided", card: c });
          cost += 0.0042;
          emit({ type: "cost", usd: cost });
        }
        const sha = Math.random().toString(16).slice(2).padEnd(40, "0");
        timeline = [{ sha, title: `Workbench: ${s.task}`, date: new Date().toISOString(), stepId: "s1" }, ...timeline];
        emit({ type: "checkpoint", sha, files: ["src/app/api/ask/route.ts", "src/lib/rag.ts"] });
        emit({ type: "done", ok: true, summary: "Validated input on POST /ask and grounded the prompt in the documents.", costUsd: cost });
      })();
      return { sessionId: id };
    },
    async stopSession() {
      waiting?.({ kind: "reject", note: "stopped" });
    },
    async answerCard(_id, a) {
      const w = waiting;
      waiting = null;
      w?.(a);
      return !!w;
    },
    async answerQuestion() {},
    async timeline() {
      return timeline;
    },
    async undo(sha) {
      const t = timeline.find((x) => x.sha === sha);
      if (t) timeline = [{ sha: Math.random().toString(16).slice(2).padEnd(40, "0"), title: `Revert "${t.title}"`, date: new Date().toISOString(), stepId: "" }, ...timeline];
      return timeline;
    },
    async owners() {
      return owners;
    },
    async setOwner(rel, mine) {
      owners = mine ? [...new Set([...owners, rel])] : owners.filter((o) => o !== rel);
      return owners;
    },
    async keyStatus() {
      return { set: true, hint: "…x7Qa", backend: "os-keychain" };
    },
    async setKey() {
      return { set: true, hint: "…new1", backend: "os-keychain" };
    },
    async clearKey() {
      return { set: false, backend: "os-keychain" };
    },
    async cleanScan() {
      await sleep(250);
      return scanResult();
    },
    async cleanApply(ids) {
      const chosen = findings.filter((f) => ids.includes(f.id) && f.fix);
      emit({ type: "clean", phase: "applied", applied: chosen.length, skipped: [] });
      const checks = [
        { name: "typecheck", command: "npm run typecheck" },
        { name: "test", command: "npm run test" },
        { name: "build", command: "npm run build" },
      ];
      const results = [];
      for (const c of checks) {
        emit({ type: "clean", phase: "check-start", ...c });
        await sleep(hash.includes("cleaning") ? 60_000 : 700);
        const r = { ...c, ok: true, ms: 700 + Math.round(Math.random() * 2000), tail: "" };
        results.push(r);
        emit({ type: "clean", phase: "check-done", result: r });
      }
      const sha = Math.random().toString(16).slice(2).padEnd(40, "0");
      const result: QuarantineResult = {
        status: "merged",
        branch: "workbench/cleanup-20261216-180200",
        sha,
        report: { applied: chosen, skipped: [], touched: chosen.map((f) => f.file ?? "") },
        checks: results,
        message: `Cleaned ${chosen.length} items. Undo it like any step.`,
      };
      findings = findings.filter((f) => !chosen.includes(f));
      timeline = [{ sha, title: `Cleanup: ${chosen.length} fixes`, date: new Date().toISOString(), stepId: "cleanup" }, ...timeline];
      emit({ type: "clean", phase: "done", result });
      return result;
    },
    async cleanIgnore(id) {
      findings = findings.filter((f) => f.id !== id);
      return scanResult();
    },
    async infraStatus() {
      return infraStatus();
    },
    async meters(): Promise<Meter[]> {
      if (!connected.has("neon")) return [];
      return [
        { provider: "neon", label: "Neon compute", used: 12.4, limit: 100, unit: "CU-hours", period: "monthly" },
        { provider: "neon", label: "Neon storage", used: 86, limit: 1024, unit: "MB", period: "never" },
        { provider: "vercel", label: "Vercel deployments today", used: 3, limit: 100, unit: "deploys", period: "daily" },
      ];
    },
    async connectAccount(id) {
      await sleep(300);
      connected.add(id);
      return infraStatus();
    },
    async disconnectAccount(id) {
      connected.delete(id);
      return infraStatus();
    },
    async provision() {
      for (const plan of planList()) {
        const lines = [...plan.creates.map((c) => `+ creates  ${c}`), ...(plan.env.length ? [`+ env      ${plan.env.join(", ")}  →  ${plan.envTargets.map((t) => (t === "local" ? ".env.local" : "host")).join(" and ")}`] : []), `  cost     ${plan.cost}`, ...(plan.undo ? [`  undo     ${plan.undo}`] : [])];
        const a = await ownCard({ title: plan.title, what: plan.what, preview: lines.join("\n"), files: plan.env.length && plan.envTargets.includes("local") ? [".env.local", ".env.example"] : [] });
        if (a.kind !== "accept") continue;
        await sleep(400);
        if (plan.provider === "neon") {
          connected.add("neon");
          resources = [...resources, { provider: "neon", kind: "database", id: "p", name: "next-rag", url: "https://console.neon.tech" }];
          envState.DATABASE_URL.local = true;
        } else if (plan.action === "create-project") {
          resources = [...resources, { provider: "vercel", kind: "project", id: "prj", name: "next-rag" }];
          for (const e of Object.values(envState)) e.host = false;
        } else if (plan.action === "create-service") {
          resources = [...resources, { provider: "render", kind: "service", id: "srv", name: "next-rag", url: "https://next-rag.onrender.com" }];
          for (const e of Object.values(envState)) e.host = e.local;
        } else for (const e of Object.values(envState)) if (e.local) e.host = true;
        emit({ type: "infra", ok: true, summary: plan.title.replace(/^Create/, "Created").replace(/^Set/, "Set") + "." });
      }
      return infraStatus();
    },
    async shipCheck(quick): Promise<ShipReport> {
      const items: ShipItem[] = [];
      for (const it of shipItems()) {
        if (it.id === "checks" && quick) it.status = "skip";
        await sleep(it.id === "checks" ? 900 : 120);
        items.push(it);
        emit({ type: "ship", item: it });
      }
      return { items, ready: !items.some((i) => i.status === "fail"), checks: [], ms: 2400 };
    },
    async deploy() {
      const a = await ownCard({ tool: "Deploy", title: "Deploy main (3f9c2a7) to production", what: "Ship check passed. Vercel builds this commit from GitHub and puts it live.", reason: "puts this version live for your users", preview: shipItems().map((i) => `${i.status === "pass" ? "✓" : i.status === "fail" ? "✗" : "!"} ${i.title}: ${i.detail}`).join("\n") });
      if (a.kind !== "accept") return { ok: false, message: "Not deployed." };
      for (const state of ["QUEUED", "BUILDING", "READY"]) {
        await sleep(600);
        emit({ type: "deploy", state, url: "https://next-rag-dev.vercel.app" });
      }
      resources = [...resources.filter((r) => r.kind !== "deployment"), { provider: "vercel", kind: "deployment", id: "dpl", name: "3f9c2a7", url: "https://next-rag-dev.vercel.app" }];
      return { ok: true, url: "https://next-rag-dev.vercel.app", state: "READY", message: "Live at https://next-rag-dev.vercel.app" };
    },
    async designLint() {
      return design;
    },
    async applyTheme(id) {
      const a = await ownCard({ tool: "Write", risk: "low", reason: "changes a file", title: "Write src/app/theme.css", what: `Add the ${id} theme tokens`, files: ["src/app/theme.css"] });
      return a.kind === "accept" ? { ok: true, path: "src/app/theme.css", message: 'Wrote src/app/theme.css. Import it once in your root layout: import "./theme.css";' } : { ok: false, message: "Not applied." };
    },
    async doctor() {
      return doctorReport();
    },
    async doctorFix(id) {
      const item = doctorReport().items.find((i) => i.id === id);
      if (!item?.fix || item.fix.kind !== "command") return { ok: false, message: item?.fix?.kind === "manual" ? item.fix.text : "Nothing to fix there.", report: doctorReport() };
      const a = await ownCard({ tool: "Setup", title: item.fix.title, what: item.fix.what, reason: "installs software or changes settings on your computer", preview: item.fix.commands.map((c) => `$ ${c.join(" ")}`).join("\n") });
      if (a.kind !== "accept") return { ok: false, message: "Skipped.", report: doctorReport() };
      await sleep(600);
      fixed.add(id);
      return { ok: true, message: `${item.fix.title}: done.`, report: doctorReport() };
    },
    async appInfo() {
      return { version: "0.5.0", platform: "win32", packaged: true, crashServer: false };
    },
    async updateStatus() {
      return update;
    },
    async updateCheck() {
      update = { state: "checking" };
      emit({ type: "update", status: update });
      await sleep(300);
      update = { state: "available", version: "0.5.1", notes: "Faster Build Map on large repos.\nFixes the Recap skip key on Windows.", checkedAt: new Date().toISOString() };
      emit({ type: "update", status: update });
      return update;
    },
    async updateDownload() {
      for (const percent of [20, 60, 100]) {
        update = { state: "downloading", version: "0.5.1", percent };
        emit({ type: "update", status: update });
        await sleep(200);
      }
      update = { state: "ready", version: "0.5.1" };
      emit({ type: "update", status: update });
      return update;
    },
    async updateInstall() {
      return update;
    },
    async crashList() {
      return crashes;
    },
    async crashRemove(id) {
      crashes = crashes.filter((c) => c.id !== id);
      return crashes;
    },
    async crashClear() {
      crashes = [];
      return crashes;
    },
    async crashSend() {
      return settings.crashReports ? { sent: 0, reason: "This build has no crash server yet; reports stay on this computer." } : { sent: 0, reason: "Crash reports are off." };
    },
    async reportError() {},
    async account() {
      return account;
    },
    async accountSignIn() {
      account = { state: "signing-in", userCode: "WDJB-MJHT", verificationUri: "https://github.com/login/device" };
      setTimeout(() => setAccount(signedIn("free")), 1500);
      return account;
    },
    async accountCancelSignIn() {
      return setAccount({ state: "signed-out", consentVersion: "2026-12-16" });
    },
    async accountSignOut() {
      return setAccount({ state: "signed-out", consentVersion: "2026-12-16" });
    },
    async accountCheckout() {
      setTimeout(() => setAccount(signedIn("pro")), 1200);
    },
    async accountCancelPro() {
      return setAccount({ ...(signedIn("pro") as Extract<AccountStatus, { state: "signed-in" }>), renews: false });
    },
    async accountExport() {
      return { saved: true };
    },
    async accountDelete(login) {
      if (account.state !== "signed-in" || login !== account.login) throw new Error("Type your GitHub login exactly to confirm.");
      return setAccount({ state: "signed-out", consentVersion: "2026-12-16" });
    },
    async diagnostics() {
      return "Workbench 0.5.0 on win32 x64, Electron 45.7.0, Node 22.20.0\nMode pair, agent claude-sdk, updates ask, account signed-out\nAgents: claude-sdk ok, claude-code missing\nToolchain: git ok, node ok, js-deps fail\nProject open: yes";
    },
    async openSupport() {},
    async settings() {
      return settings;
    },
    async saveSettings(p) {
      settings = { ...settings, ...p };
      return settings;
    },
    onEvent(cb) {
      listeners.add(cb);
      if (hash.includes("run") && listeners.size === 1) setTimeout(() => void api.startSession({ task: "Validate questions on POST /ask and ground the prompt", agent: "claude-sdk", mode: settings.mode, budgetUsd: 2 }), 200);
      return () => listeners.delete(cb);
    },
  };
  return api;
}

export const wb: WorkbenchApi = typeof window !== "undefined" && window.wb ? window.wb : mockApi();
