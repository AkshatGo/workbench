import type { AgentStatus, CardAnswer, Settings, StepCard, TimelineItem, UiEvent, WorkbenchApi } from "../shared/api.ts";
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
