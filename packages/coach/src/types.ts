/**
 * Coach: the parts of the loop around the code. The Idea Room turns a rough
 * idea into a brief and a first slice; the Recap closes a session with what
 * changed and a few questions; Sprint mode is the setting for a deadline.
 * Plain data only: the renderer imports this file.
 */

export type Stack = "javascript" | "python" | "either";

export interface Profile {
  /** Hours the developer can put in before the first slice should work. */
  hours: number;
  /** Optional hard deadline, ISO date-time. */
  deadline?: string;
  /** What they are comfortable with, in their words: "React, a bit of SQL". */
  skills: string;
  stack: Stack;
}

/** One idea, scored on the two axes that matter for picking. */
export interface Candidate {
  id: string;
  title: string;
  /** One sentence: what it does. */
  pitch: string;
  forWho: string;
  /** 1 to 5: how much it matters to the people it is for. */
  value: number;
  /** 1 to 5: how much work the first slice is, given the hours. */
  effort: number;
  /** One line on why those scores. */
  why: string;
  /** The biggest unknown. */
  risk: string;
  /** Who set the scores: the model's guess, or the developer's own. */
  scoredBy: "model" | "you";
}

export interface SliceStep {
  title: string;
  /** The task as the developer would give it to an agent. */
  prompt: string;
  /** Rough minutes, for the timer and the scope cutter. */
  minutes: number;
  /** Must-haves stay when time runs short; the rest can be cut. */
  must: boolean;
  done?: boolean;
}

export interface Brief {
  title: string;
  forWho: string;
  problem: string;
  /** The smallest version that works end to end. */
  firstSlice: { summary: string; steps: SliceStep[] };
  outOfScope: string[];
  /** Three questions that would kill the idea if the answer is bad. */
  killQuestions: string[];
  stack: { language: "javascript" | "python"; framework: "nextjs" | "express" | "fastapi" | "flask"; data: string | null; ai: string | null; host: "vercel" | "render" };
  /** The planned Build Map: names of the boxes the first slice needs. */
  map: { pages: string[]; api: string[]; data: string[]; ai: string[]; services: string[] };
  createdAt: string;
}

export type IdeaPhase = "intake" | "compare" | "brief" | "saved";

/** The Idea Room as it stands. It is a timeboxed flow, not a chat. */
export interface IdeaRoomState {
  phase: IdeaPhase;
  startedAt: string;
  timeboxMinutes: number;
  /** An existing repo asks "what next?" instead of "what first?". */
  existing: boolean;
  profile: Profile;
  ideas: string[];
  candidates: Candidate[];
  picked?: string;
  brief?: Brief;
  usd: number;
}

export interface RecapQuestion {
  id: string;
  /** Short name of what it checks, for the ledger: "auth middleware order". */
  concept: string;
  question: string;
  choices: string[];
  answer: number;
  /** One or two sentences, shown after answering. */
  explain: string;
  /** Where in the code it lives. */
  file?: string;
}

export interface MapChange {
  kind: "added" | "removed" | "changed";
  lane: string;
  label: string;
  file?: string;
}

export interface Recap {
  sessionId?: string;
  task: string;
  since: string;
  commits: { sha: string; title: string }[];
  files: string[];
  map: MapChange[];
  /** Pair-mode questions the developer answered during the session. */
  decisions: { question: string; answer: string }[];
  questions: RecapQuestion[];
  /** Concepts left out because the developer already knows them. */
  skippedKnown: string[];
  /** Why there are no questions, when there are none. */
  quiet?: string;
  usd: number;
}

export interface RecapAnswer {
  id: string;
  /** Index chosen, or "skip". */
  choice: number | "skip";
}

export interface SprintSettings {
  on: boolean;
  startedAt: string;
  /** ISO date-time the work must be live by. */
  deadline: string;
  /** Recap and Pair questions: off by default in a sprint. */
  questions: boolean;
  /** Ping the live URL so a sleeping free host answers fast for the demo. */
  keepWarm: boolean;
}

export interface ScopeCut {
  minutesLeft: number;
  minutesNeeded: number;
  /** Steps Workbench suggests dropping, last-added and nice-to-have first. */
  drop: SliceStep[];
  keep: SliceStep[];
  fits: boolean;
  message: string;
}

export interface AnswerResult {
  id: string;
  concept: string;
  outcome: "correct" | "wrong" | "skipped";
  explain: string;
  correctChoice: string;
  /** Now known for good: not asked again. */
  mastered: boolean;
}

export interface WarmPing {
  at: string;
  ok: boolean;
  status?: number;
  ms: number;
}
