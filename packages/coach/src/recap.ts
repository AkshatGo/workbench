import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { checkpoint, git, Ledger, listSessionRecords, redact, SecretVault, type SessionRecord } from "@workbench/core";
import { buildMap, type BuildMap } from "@workbench/map";
import type { Model } from "./llm.ts";
import type { AnswerResult, MapChange, Recap, RecapAnswer, RecapQuestion } from "./types.ts";

/**
 * The Recap: three to five minutes at the end of a session. What changed on
 * the map, two or three explain-back questions about the developer's own code,
 * and notes appended to NOTES.md. Concepts answered correctly twice are not
 * asked again; Sprint mode turns questions off.
 */

export interface RecapOptions {
  /** The session to recap; defaults to the latest finished one. */
  session?: SessionRecord;
  /** Recap since this commit instead of the session's start. */
  since?: string;
  model?: Model | null;
  /** False in Sprint mode or when the developer turned questions off. */
  questions?: boolean;
  /** How many questions, 2 or 3. */
  count?: number;
  vault?: SecretVault;
}

const MAX_DIFF = 60_000;

export async function gatherRecap(root: string, opts: RecapOptions = {}): Promise<Recap> {
  const session = opts.session ?? listSessionRecords(root, 1)[0];
  const since = opts.since ?? session?.startSha ?? (await firstCommit(root));
  const sinceShort = (await git(root, ["rev-parse", "--short", since])).trim();
  const log = (await git(root, ["log", "--format=%h%x00%s", `${since}..HEAD`])).trim();
  const commits = log ? log.split("\n").map((l) => ({ sha: l.split("\0")[0]!, title: l.split("\0")[1] ?? "" })) : [];
  const files = (await git(root, ["diff", "--name-only", since, "HEAD"])).trim().split("\n").filter(Boolean);
  const map = files.length ? await mapChanges(root, since, files) : [];
  const decisions = (session?.answers ?? []).map((a) => ({ question: a.question, answer: a.answer }));
  const recap: Recap = { sessionId: session?.id, task: session?.task ?? commits[0]?.title ?? "Recent work", since: sinceShort, commits, files, map, decisions, questions: [], skippedKnown: [], usd: 0 };

  if (!files.length) return { ...recap, quiet: "Nothing changed since then, so there is nothing to ask about." };
  if (opts.questions === false) return { ...recap, quiet: "Questions are off (Sprint mode or your setting)." };
  if (!opts.model) return { ...recap, quiet: "Add your Anthropic key to get two or three questions about the code you just changed." };

  const ledger = new Ledger(root);
  const known = ledger.masteredList();
  const diff = await sessionDiff(root, since, opts.vault);
  const r = await opts.model.json({
    system: "You check that a developer understands code that was just written in their project, often by an AI agent. Ask about why the code works the way it does, what would break, and the design choice made, not trivia or syntax. Plain words, no emoji.",
    prompt: [
      `Task of the session: ${recap.task}`,
      decisions.length ? `Their answers during the session:\n${decisions.map((d) => `- ${d.question} → ${d.answer}`).join("\n")}` : "",
      known.length ? `They already know these concepts; do not ask about them: ${known.join("; ")}.` : "",
      `Write ${Math.min(3, Math.max(2, opts.count ?? 2))} multiple-choice questions about this change. Each has 3 or 4 choices, one correct (answer is its 0-based index), a short concept name for tracking (e.g. "session cookie expiry"), a one-to-two sentence explanation, and the file it is about.`,
      `The change (git diff${diff.cut ? ", cut to fit" : ""}):\n${diff.text}`,
    ]
      .filter(Boolean)
      .join("\n\n"),
    schema: z.object({ questions: z.array(z.object({ concept: z.string(), question: z.string(), choices: z.array(z.string()), answer: z.number().int(), explain: z.string(), file: z.string().nullable() })) }),
    maxTokens: 6000,
    effort: "medium",
  });
  const questions: RecapQuestion[] = [];
  const skippedKnown: string[] = [];
  for (const q of r.value.questions) {
    if (q.choices.length < 2 || q.answer < 0 || q.answer >= q.choices.length) continue;
    if (ledger.mastered(q.concept)) {
      skippedKnown.push(q.concept);
      continue;
    }
    questions.push({ id: randomUUID().slice(0, 8), concept: q.concept, question: q.question, choices: q.choices.slice(0, 4), answer: q.answer, explain: q.explain, ...(q.file ? { file: q.file } : {}) });
  }
  return { ...recap, questions: questions.slice(0, 3), skippedKnown, usd: r.usd };
}


/** Grade answers and record them in the ledger. */
export function answerRecap(root: string, recap: Recap, answers: RecapAnswer[]): AnswerResult[] {
  const ledger = new Ledger(root);
  return recap.questions.map((q) => {
    const a = answers.find((x) => x.id === q.id);
    const outcome = !a || a.choice === "skip" ? "skipped" : a.choice === q.answer ? "correct" : "wrong";
    ledger.record(q.concept, outcome);
    return { id: q.id, concept: q.concept, outcome, explain: q.explain, correctChoice: q.choices[q.answer]!, mastered: ledger.mastered(q.concept) };
  });
}

/** The NOTES.md section for this recap. */
export function notesSection(recap: Recap, results: AnswerResult[] = [], now = new Date()): string {
  const lines = [`## ${now.toISOString().slice(0, 10)}: ${recap.task}`, ""];
  if (recap.map.length) {
    lines.push("What changed on the map:", "");
    for (const m of recap.map) lines.push(`- ${m.kind} ${m.lane}: ${m.label}${m.file ? ` (${m.file})` : ""}`);
    lines.push("");
  } else if (recap.files.length) {
    lines.push(`Files changed: ${recap.files.slice(0, 12).join(", ")}${recap.files.length > 12 ? ` and ${recap.files.length - 12} more` : ""}.`, "");
  }
  if (recap.decisions.length) {
    lines.push("Decisions:", "");
    for (const d of recap.decisions) lines.push(`- ${d.question} ${d.answer}`);
    lines.push("");
  }
  const learned = results.filter((r) => r.outcome !== "skipped");
  if (learned.length) {
    lines.push("Checked:", "");
    for (const r of learned) lines.push(`- ${r.concept}: ${r.outcome === "correct" ? "got it" : "worth another look"}. ${r.explain}`);
    lines.push("");
  }
  if (recap.commits.length) lines.push(`Steps: ${recap.commits.map((c) => c.sha).join(", ")} (since ${recap.since}).`, "");
  return lines.join("\n");
}

/** Append to NOTES.md and commit it as one step. The developer asked for this by pressing Save. */
export async function saveNotes(root: string, section: string, title: string): Promise<string | null> {
  const file = path.join(root, "NOTES.md");
  if (!existsSync(file)) writeFileSync(file, "# Notes\n\nWhat you built and learned, one session at a time.\n");
  appendFileSync(file, "\n" + section.trimEnd() + "\n");
  return checkpoint(root, { stepId: `recap-${randomUUID().slice(0, 8)}`, title: `Recap: ${title}`.slice(0, 72), files: ["NOTES.md"] });
}

async function firstCommit(root: string): Promise<string> {
  // No session yet: recap the last ten commits at most.
  const n = Number((await git(root, ["rev-list", "--count", "HEAD"])).trim());
  return n > 10 ? "HEAD~10" : (await git(root, ["rev-list", "--max-parents=0", "HEAD"])).trim().split("\n")[0]!;
}

async function sessionDiff(root: string, since: string, vault?: SecretVault): Promise<{ text: string; cut: boolean }> {
  const raw = await git(root, ["diff", "--no-color", "-U3", since, "HEAD", "--", ".", ":(exclude)*.lock", ":(exclude)package-lock.json", ":(exclude)pnpm-lock.yaml", ":(exclude)*.min.*", ":(exclude).env*"]);
  // Secrets never go to the model, even ones that slipped into a commit.
  const text = redact(raw, vault);
  return text.length > MAX_DIFF ? { text: text.slice(0, MAX_DIFF), cut: true } : { text, cut: false };
}

/** Boxes added, removed, or whose code changed, between two commits. */
export async function mapChanges(root: string, since: string, files: string[]): Promise<MapChange[]> {
  const now = await buildMap(root);
  let before: BuildMap | null = null;
  const dir = mkdtempSync(path.join(tmpdir(), "wb-recap-"));
  try {
    await git(root, ["worktree", "add", "--detach", "-q", dir, since]);
    before = await buildMap(dir);
  } catch {
    before = null;
  } finally {
    await git(root, ["worktree", "remove", "--force", dir]).catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  }
  const out: MapChange[] = [];
  const old = new Map((before?.boxes ?? []).map((b) => [b.id, b]));
  const changed = new Set(files);
  for (const b of now.boxes) {
    const o = old.get(b.id);
    if (!o) out.push({ kind: "added", lane: b.lane, label: b.label, ...(b.file ? { file: b.file } : {}) });
    else if (b.file && changed.has(b.file)) out.push({ kind: "changed", lane: b.lane, label: b.label, file: b.file });
    old.delete(b.id);
  }
  if (before) for (const b of old.values()) out.push({ kind: "removed", lane: b.lane, label: b.label, ...(b.file ? { file: b.file } : {}) });
  return out;
}
