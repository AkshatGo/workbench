import type { AnswerResult, Brief, Candidate, IdeaRoomState, InfraStatus, ProjectInfo, Recap, SprintStatus, UiEvent, WorkbenchApi } from "../shared/api.ts";

type CoachApi = Pick<
  WorkbenchApi,
  | "idea"
  | "ideaCompare"
  | "ideaRescore"
  | "ideaPick"
  | "ideaEditBrief"
  | "ideaSave"
  | "ideaNewProject"
  | "ideaReset"
  | "brief"
  | "recap"
  | "recapAnswer"
  | "recapSave"
  | "sprint"
  | "sprintStart"
  | "sprintUpdate"
  | "sprintStop"
  | "sprintCut"
  | "writeReadme"
>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, import.meta.env?.MODE === "test" ? ms / 5 : ms));

/**
 * Idea Room, Recap and Sprint for the browser preview. Hash flags:
 * #idea (ideas compared), #brief (brief drafted), #recap, #sprint (deadline in 3h).
 */
export function mockCoach(hash: string, emit: (e: UiEvent) => void, onOpen: (p: ProjectInfo) => void): CoachApi {
  const now = Date.now();
  const candidates: Candidate[] = [
    { id: "a", title: "Lecture notes Q&A", pitch: "Upload a semester of lecture PDFs and ask questions that cite the slide they came from.", forWho: "Students the week before exams", value: 4, effort: 2, why: "Real pain every term; the first slice is one upload and one question.", risk: "PDF slides with no text layer need OCR.", scoredBy: "model" },
    { id: "b", title: "Hostel mess menu bot", pitch: "A WhatsApp bot that answers what is for dinner and collects ratings.", forWho: "Students in one hostel", value: 3, effort: 3, why: "Useful but small audience; WhatsApp setup takes time.", risk: "WhatsApp Business API approval can take days.", scoredBy: "model" },
    { id: "c", title: "Lab report checker", pitch: "Checks a lab report against the rubric and points at missing sections.", forWho: "First-year engineering students", value: 4, effort: 4, why: "Valuable, but every lab has its own rubric.", risk: "Rubrics vary; may need one per course.", scoredBy: "model" },
  ];
  const brief: Brief = {
    title: "Lecture notes Q&A",
    forWho: "Students the week before exams",
    problem: "Answers are spread over 30 slide decks; searching them by hand takes hours.",
    firstSlice: {
      summary: "Upload one PDF, ask one question, get an answer that names the slide.",
      steps: [
        { title: "Upload page and PDF text extraction", prompt: "Add a page with a PDF upload that extracts the text per slide and stores it in a documents table.", minutes: 45, must: true, done: hash.includes("recap") },
        { title: "Store chunks with embeddings", prompt: "Split each slide's text into chunks, embed them, and store them with the slide number.", minutes: 40, must: true },
        { title: "Ask endpoint that cites slides", prompt: "Add POST /api/ask that finds the closest chunks and answers with the slide numbers it used.", minutes: 50, must: true },
        { title: "Answer page with citations", prompt: "Show the answer with links to each cited slide.", minutes: 35, must: false },
        { title: "Sign in with Google", prompt: "Add Google sign-in so each student sees only their own uploads.", minutes: 40, must: false },
      ],
    },
    outOfScope: ["OCR for scanned slides", "Sharing notes between students", "Mobile app"],
    killQuestions: ["Will students upload their notes, or is that too much friction?", "Do the answers cite the right slide often enough to trust?", "Is a free tier enough for a class of 60?"],
    stack: { language: "javascript", framework: "nextjs", data: "Postgres (Neon) + pgvector", ai: "Claude", host: "vercel" },
    map: { pages: ["/upload", "/ask"], api: ["POST /api/upload", "POST /api/ask"], data: ["documents", "chunks"], ai: ["Claude"], services: ["Neon"] },
    createdAt: new Date(now - 3600_000).toISOString(),
  };
  let room: IdeaRoomState | null =
    hash.includes("idea") || hash.includes("brief")
      ? {
          phase: hash.includes("brief") ? "brief" : "compare",
          startedAt: new Date(now - 7 * 60_000).toISOString(),
          timeboxMinutes: 20,
          existing: false,
          profile: { hours: 6, skills: "React, a bit of SQL", stack: "javascript" },
          ideas: ["lecture notes Q&A", "mess menu bot", "lab report checker"],
          candidates,
          ...(hash.includes("brief") ? { picked: "a", brief } : {}),
          usd: 0.031,
        }
      : null;
  let saved: Brief | null = hash.includes("open") ? brief : null;

  const recap: Recap = {
    sessionId: "mock-session",
    task: "Validate questions on POST /ask and ground the prompt",
    since: new Date(now - 40 * 60_000).toISOString(),
    commits: [
      { sha: "8b1e4f2", title: "Workbench: reject empty questions on POST /ask" },
      { sha: "c90d7a3", title: "Workbench: answer only from the documents" },
    ],
    files: ["src/app/api/ask/route.ts", "src/lib/rag.ts"],
    map: [
      { kind: "changed", lane: "api", label: "POST /api/ask", file: "src/app/api/ask/route.ts" },
      { kind: "changed", lane: "ai", label: "Claude", file: "src/lib/rag.ts" },
      { kind: "added", lane: "data", label: "chunks", file: "src/db/schema.ts" },
    ],
    decisions: [{ question: "What should the model do when the input is off-topic or empty?", answer: "Say it can't find it in the notes, and suggest a better question." }],
    questions: [
      { id: "q1", concept: "input validation", question: "Why does POST /ask check the question before calling the model?", choices: ["To save a model call and return a clear 400 for empty input", "Because the model rejects empty strings with an error", "So the database stays small"], answer: -1, explain: "", file: "src/app/api/ask/route.ts" },
      { id: "q2", concept: "grounding prompt", question: "What does the system prompt in src/lib/rag.ts make the model do when the documents miss the answer?", choices: ["Guess from general knowledge", "Say the documents don't contain it", "Return an empty string"], answer: -1, explain: "", file: "src/lib/rag.ts" },
      { id: "q3", concept: "retrieval limit", question: "How many chunks does answer() send to the model?", choices: ["All of them", "5", "1"], answer: -1, explain: "", file: "src/lib/rag.ts" },
    ],
    skippedKnown: ["env vars"],
    usd: 0.018,
  };
  const key: Record<string, { i: number; explain: string }> = {
    q1: { i: 0, explain: "Empty input never reaches the model: the route answers 400 with a message the UI can show." },
    q2: { i: 1, explain: "The system prompt says to answer only from the documents and to say so when they don't cover it." },
    q3: { i: 1, explain: ".limit(5) on the chunks query: five chunks go into the prompt." },
  };

  let sprint: SprintStatus = hash.includes("sprint")
    ? {
        settings: { on: true, startedAt: new Date(now - 3600_000).toISOString(), deadline: new Date(now + 4 * 3600_000 + 40 * 60_000).toISOString(), questions: false, keepWarm: true },
        minutesLeft: 280,
        timer: "4h 40m left",
        cut: null,
        warm: { url: "https://next-rag-dev.vercel.app", running: true, last: { at: new Date(now - 4 * 60_000).toISOString(), ok: true, status: 200, ms: 182 } },
      }
    : { settings: null, minutesLeft: null, timer: null, cut: null, warm: null };

  const cutFor = (minutesLeft: number) => {
    const steps = (saved ?? brief).firstSlice.steps.filter((s) => !s.done);
    const need = steps.reduce((a, s) => a + s.minutes, 0);
    const budget = Math.floor(minutesLeft * 0.7);
    const keep = [...steps];
    const drop = [];
    let total = need;
    for (let i = keep.length - 1; i >= 0 && total > budget; i--) {
      if (keep[i]!.must) continue;
      total -= keep[i]!.minutes;
      drop.unshift(...keep.splice(i, 1));
    }
    return { minutesLeft, minutesNeeded: need, drop, keep, fits: total <= budget, message: total <= budget ? (drop.length ? `Drop ${drop.length} nice-to-have step${drop.length === 1 ? "" : "s"} and the rest fits with time to deploy.` : "Everything left fits, with time to deploy.") : "Even the must-haves do not fit. Cut one of them or move the deadline." };
  };
  const withCut = (s: SprintStatus): SprintStatus => (s.settings && s.minutesLeft !== null ? { ...s, cut: cutFor(s.minutesLeft) } : s);
  sprint = withCut(sprint);

  return {
    async idea() {
      return room;
    },
    async ideaCompare(input) {
      await sleep(700);
      room = { phase: "compare", startedAt: room?.startedAt ?? new Date().toISOString(), timeboxMinutes: 20, existing: input.existing, profile: input.profile, ideas: input.ideas, candidates: candidates.slice(0, Math.max(1, Math.min(3, input.ideas.length))), usd: 0.02 };
      return room;
    },
    async ideaRescore(id, s) {
      if (!room) throw new Error("Start the Idea Room first.");
      room = { ...room, candidates: room.candidates.map((c) => (c.id === id ? { ...c, ...s, scoredBy: "you" } : c)) };
      return room;
    },
    async ideaPick(id) {
      if (!room) throw new Error("Start the Idea Room first.");
      await sleep(700);
      room = { ...room, phase: "brief", picked: id, brief: { ...brief, title: room.candidates.find((c) => c.id === id)?.title ?? brief.title } };
      return room;
    },
    async ideaEditBrief(patch) {
      if (!room?.brief) throw new Error("Pick an idea first.");
      room = { ...room, brief: { ...room.brief, ...patch } };
      return room;
    },
    async ideaSave() {
      if (!room?.brief) return { ok: false, message: "Pick an idea first." };
      saved = room.brief;
      room = { ...room, phase: "saved" };
      return { ok: true, message: "Wrote BRIEF.md. The planned boxes are on the map, dashed." };
    },
    async ideaNewProject() {
      if (!room?.brief) return null;
      saved = room.brief;
      room = { ...room, phase: "saved" };
      const p = { root: "/home/dev/lecture-notes-qa", name: "lecture-notes-qa", branch: "main", clean: true };
      onOpen(p);
      return p;
    },
    async ideaReset() {
      room = null;
      return null;
    },
    async brief() {
      return saved;
    },
    async recap() {
      await sleep(500);
      return recap;
    },
    async recapAnswer(answers) {
      const out: AnswerResult[] = answers.map((a) => {
        const q = recap.questions.find((x) => x.id === a.id)!;
        const k = key[a.id]!;
        const outcome = a.choice === "skip" ? "skipped" : a.choice === k.i ? "correct" : "wrong";
        return { id: a.id, concept: q.concept, outcome, explain: k.explain, correctChoice: q.choices[k.i]!, mastered: outcome === "correct" && q.concept === "input validation" };
      });
      return out;
    },
    async recapSave() {
      return { ok: true, message: "Added this session to NOTES.md." };
    },
    async sprint() {
      return sprint;
    },
    async sprintStart(deadline, opts) {
      const minutesLeft = Math.round((Date.parse(deadline) - Date.now()) / 60_000);
      if (!(minutesLeft > 0)) throw new Error("Pick a deadline in the future.");
      sprint = withCut({ settings: { on: true, startedAt: new Date().toISOString(), deadline, ...opts }, minutesLeft, timer: `${Math.floor(minutesLeft / 60)}h ${minutesLeft % 60}m left`, cut: null, warm: null });
      return sprint;
    },
    async sprintUpdate(patch) {
      if (!sprint.settings) throw new Error("No sprint is running.");
      sprint = { ...sprint, settings: { ...sprint.settings, ...patch }, warm: patch.keepWarm === false ? null : sprint.warm };
      return sprint;
    },
    async sprintStop() {
      sprint = { settings: null, minutesLeft: null, timer: null, cut: null, warm: null };
      return sprint;
    },
    async sprintCut(titles) {
      if (saved) saved = { ...saved, firstSlice: { ...saved.firstSlice, steps: saved.firstSlice.steps.filter((s) => !titles.includes(s.title)) }, outOfScope: [...saved.outOfScope, ...titles] };
      sprint = withCut(sprint);
      return sprint;
    },
    async writeReadme() {
      emit({ type: "infra", ok: true, summary: "Wrote README.md with the Build Map as its diagram." });
      return { ok: true, message: "Wrote README.md with the Build Map as its diagram." };
    },
  };
}

/** Host choice for the preview: only before a host is linked. */
export function mockSetHost(status: InfraStatus, host: "vercel" | "render"): InfraStatus {
  const linked = status.resources.find((r) => (r.provider === "vercel" && r.kind === "project") || (r.provider === "render" && r.kind === "service"));
  if (linked && linked.provider !== host) throw new Error(`This project already deploys to ${linked.provider === "vercel" ? "Vercel" : "Render"}.`);
  return { ...status, host, hostChosen: true };
}
