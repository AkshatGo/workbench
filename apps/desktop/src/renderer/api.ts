import type { AgentStatus, CardAnswer, Finding, QuarantineResult, ScanResult, Settings, StepCard, TimelineItem, UiEvent, WorkbenchApi } from "../shared/api.ts";
import { DEFAULT_SETTINGS } from "../shared/api.ts";
import mock from "./mock-data.json";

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
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

  const api: WorkbenchApi = {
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
      return mock.map as never;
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
