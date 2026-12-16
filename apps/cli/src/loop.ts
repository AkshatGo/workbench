import { createInterface } from "node:readline/promises";
import { listCheckpoints, SecretVault, type Approver } from "@workbench/core";
import { buildMap } from "@workbench/map";
import { Infra } from "@workbench/infra";
import {
  activeSprint,
  answerRecap,
  applyCut,
  briefMarkdown,
  compareIdeas,
  createProject,
  draftBrief,
  gatherRecap,
  KeepWarm,
  loadBrief,
  loadSprint,
  newRoom,
  notesSection,
  pick,
  readmeFor,
  saveBrief,
  saveNotes,
  scopeCut,
  startSprint,
  stopSprint,
  storeBrief,
  timerText,
  minutesUntil,
  writeReadme,
  type Model,
  type RecapAnswer,
  type Stack,
} from "@workbench/coach";
import { c } from "./ui.ts";

/**
 * The CLI side of the loop around the code: Idea Room, Recap, Sprint mode, README.
 * Same functions the desktop app calls; the terminal is just another face.
 */

async function ask(q: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(q)).trim();
  } finally {
    rl.close();
  }
}

const dots = (n: number) => "●".repeat(n) + c.dim("○".repeat(5 - n));

export interface IdeaOptions {
  hours?: string;
  skills?: string;
  stack?: string;
  pick?: string;
  new?: string;
  ai: boolean;
}

export async function ideaCommand(ideasIn: string[], o: IdeaOptions, ctx: { root: string | null; model: Model | null; approver: Approver }): Promise<void> {
  const tty = process.stdin.isTTY;
  const model = o.ai ? ctx.model : null;
  if (o.ai && !model) console.log(c.warn("No Anthropic key: you will score the ideas and fill the brief yourself.") + c.dim(" (wb key set)"));
  let ideas = ideasIn;
  if (!ideas.length && tty) {
    console.log(c.dim("Up to three ideas, one per line. An empty line ends; none at all and Workbench suggests some."));
    for (let i = 0; i < 3; i++) {
      const l = await ask(`  idea ${i + 1} › `);
      if (!l) break;
      ideas.push(l);
    }
  }
  const hours = Number(o.hours ?? (tty ? await ask("Hours you can put in before the first slice should work › ") : "4")) || 4;
  const skills = o.skills ?? (tty ? await ask("What you are comfortable with (e.g. React, some SQL) › ") : "");
  const stackIn = (o.stack ?? (tty ? await ask("JavaScript, Python or either? [j/p/e] › ") : "e")).toLowerCase();
  const stack: Stack = stackIn.startsWith("j") ? "javascript" : stackIn.startsWith("p") ? "python" : "either";

  const existing = !!ctx.root && !o.new;
  const repo = existing ? { name: ctx.root!.split(/[\\/]/).pop()!, map: await buildMap(ctx.root!), brief: loadBrief(ctx.root!), recent: (await listCheckpoints(ctx.root!, 10)).map((x) => x.title) } : undefined;
  let room = newRoom({ hours, skills, stack }, ideas, existing);
  console.log(c.dim(`\nIdea Room: ${room.timeboxMinutes} minutes. Compare, pick one, leave with a brief.`));
  room = await compareIdeas(room, model, repo);
  console.log("");
  console.log(c.dim("     VALUE      EFFORT     IDEA"));
  for (const k of room.candidates) {
    console.log(` ${c.bold(k.id)}   ${dots(k.value)}  ${dots(k.effort)}  ${c.bold(k.title)}${k.forWho ? c.dim(`  for ${k.forWho}`) : ""}`);
    if (k.pitch && k.pitch !== k.title) console.log(`                         ${k.pitch}`);
    if (k.why) console.log(c.dim(`                         ${k.why}${k.risk ? ` Risk: ${k.risk}` : ""}`));
  }
  const choice = (o.pick ?? (tty ? await ask(`\nPick one [${room.candidates.map((x) => x.id).join("/")}] › `) : "")).toLowerCase();
  if (!room.candidates.some((x) => x.id === choice)) {
    console.log(c.warn("No pick, no brief. The Idea Room ends with one choice: run it again with --pick."));
    process.exitCode = 1;
    return;
  }
  room = await draftBrief(pick(room, choice), model, repo);
  const brief = room.brief!;
  console.log("\n" + briefMarkdown(brief));
  if (room.usd) console.log(c.dim(`Model spend: $${room.usd.toFixed(4)}`));
  if (o.new) {
    const root = await createProject(o.new, brief);
    console.log(`${c.mine("✓")} Started ${root} with BRIEF.md, NOTES.md and a .gitignore.`);
    const first = brief.firstSlice.steps[0];
    if (first) console.log(c.dim(`First step: cd ${root} && wb run "${first.prompt.replace(/"/g, "'")}"`));
    return;
  }
  if (!ctx.root) {
    console.log(c.dim("Not in a repo: nothing saved. Use --new <folder> to start a project from this brief."));
    return;
  }
  const r = await saveBrief(ctx.root, brief, ctx.approver);
  console.log(r.ok ? `${c.mine("✓")} ${r.message}` : c.dim(r.message));
}

export async function recapCommand(root: string, o: { since?: string; questions: boolean; save?: boolean }, ctx: { model: Model | null; vault: SecretVault }): Promise<void> {
  const sprint = activeSprint(root);
  const questions = o.questions && !(sprint && !sprint.questions);
  const recap = await gatherRecap(root, { since: o.since, model: ctx.model, questions, vault: ctx.vault });
  console.log(`${c.bold("Recap")} ${c.dim("·")} ${recap.task} ${c.dim(`· since ${recap.since}`)}`);
  if (recap.commits.length) console.log(c.dim(`${recap.commits.length} step${recap.commits.length === 1 ? "" : "s"}, ${recap.files.length} file${recap.files.length === 1 ? "" : "s"}`));
  console.log(c.bold("\nON THE MAP"));
  if (!recap.map.length) console.log(c.dim("  no boxes changed"));
  for (const m of recap.map) console.log(`  ${m.kind === "added" ? c.mine("+") : m.kind === "removed" ? c.fail("−") : c.warn("~")} ${m.lane.padEnd(9)} ${m.label}  ${c.dim(m.file ?? "")}`);
  if (recap.decisions.length) {
    console.log(c.bold("\nYOUR DECISIONS"));
    for (const d of recap.decisions) console.log(`  ${d.question}\n    ${c.mine(d.answer)}`);
  }
  const answers: RecapAnswer[] = [];
  if (recap.questions.length && process.stdin.isTTY) {
    console.log(c.bold("\nCHECK") + c.dim("  (s skips; a concept you get right twice is not asked again)"));
    for (const q of recap.questions) {
      console.log(`\n  ${q.question}${q.file ? c.dim(`  ${q.file}`) : ""}`);
      q.choices.forEach((ch, i) => console.log(`    ${i + 1}. ${ch}`));
      const a = await ask("  › ");
      const n = Number(a) - 1;
      answers.push({ id: q.id, choice: a.toLowerCase() === "s" || !(n >= 0 && n < q.choices.length) ? "skip" : n });
    }
  } else if (recap.quiet) console.log(c.dim(`\n${recap.quiet}`));
  const results = answerRecap(root, recap, answers);
  for (const r of results.filter((x) => x.outcome !== "skipped")) console.log(`  ${r.outcome === "correct" ? c.mine("✓") : c.warn("✗")} ${r.concept}: ${r.explain}${r.mastered ? c.dim("  (known: not asked again)") : ""}`);
  if (recap.skippedKnown.length) console.log(c.dim(`  Not asked (you know these): ${recap.skippedKnown.join(", ")}`));
  const section = notesSection(recap, results);
  const save = o.save ?? (process.stdin.isTTY ? !/^n/i.test(await ask("\nAdd this to NOTES.md? [Y/n] › ")) : false);
  if (save) {
    await saveNotes(root, section, recap.task);
    console.log(`${c.mine("✓")} Added to NOTES.md as one step.`);
  }
}

function parseUntil(s: string, now = new Date()): Date {
  const rel = /^(\d+(?:\.\d+)?)\s*(h|m|min|d)$/i.exec(s.trim());
  if (rel) return new Date(now.getTime() + Number(rel[1]) * (rel[2]!.toLowerCase() === "h" ? 3600_000 : rel[2]!.toLowerCase() === "d" ? 86400_000 : 60_000));
  const hm = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (hm) {
    const d = new Date(now);
    d.setHours(Number(hm[1]), Number(hm[2]), 0, 0);
    if (d <= now) d.setDate(d.getDate() + 1);
    return d;
  }
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new Error(`Could not read "${s}". Use 18:00, 3h, 90m or an ISO date.`);
  return d;
}

export async function sprintCommand(root: string, action: string, o: { until?: string; questions?: boolean; warm?: boolean }, ctx: { infra: Infra; approver: Approver }): Promise<void> {
  if (action === "start") {
    if (!o.until) throw new Error("Say when: wb sprint start --until 18:00 (or 3h, or an ISO date).");
    const s = startSprint(root, parseUntil(o.until), { questions: !!o.questions, keepWarm: o.warm !== false });
    console.log(`${c.mine("✓")} Sprint on until ${new Date(s.deadline).toLocaleString()}: ${timerText(s)}. Questions ${s.questions ? "on" : "off"}, keep-warm ${s.keepWarm ? "on" : "off"}.`);
  } else if (action === "stop") {
    stopSprint(root);
    console.log(`${c.mine("✓")} Sprint off. Questions are back to your usual setting.`);
    return;
  }
  const s = loadSprint(root);
  if (!s?.on) {
    console.log(c.dim("No sprint running. Start one: wb sprint start --until 18:00"));
    return;
  }
  const left = minutesUntil(s);
  console.log(`${c.bold("Sprint")} ${left < 60 ? c.warn(timerText(s)) : timerText(s)}`);
  const brief = loadBrief(root);
  if (!brief) {
    console.log(c.dim("No brief, so no scope to cut. Make one: wb idea"));
  } else {
    const cut = scopeCut(brief, Math.max(0, left));
    console.log(cut.fits ? c.mine(cut.message) : c.warn(cut.message));
    for (const st of cut.keep) console.log(`  ${c.mine("keep")}  ${st.title} ${c.dim(`~${st.minutes} min${st.must ? "" : ", nice to have"}`)}`);
    for (const st of cut.drop) console.log(`  ${c.warn("drop")}  ${st.title} ${c.dim(`~${st.minutes} min`)}`);
    if (action === "cut" && cut.drop.length) {
      storeBrief(root, applyCut(brief, cut.drop.map((x) => x.title)));
      console.log(`${c.mine("✓")} Moved ${cut.drop.length} step${cut.drop.length === 1 ? "" : "s"} to Out of scope in the brief.`);
    } else if (cut.drop.length) console.log(c.dim("Accept the cut: wb sprint cut"));
  }
  if (action === "warm") {
    const status = await ctx.infra.status();
    const live = [...status.resources].reverse().find((r) => r.kind === "deployment" || (r.provider === "render" && r.kind === "service"));
    if (!live?.url) throw new Error("Nothing deployed yet to keep warm. Deploy first: wb deploy");
    const kw = new KeepWarm(live.url, new Date(s.deadline));
    console.log(c.dim(`Pinging ${live.url} every 10 minutes until an hour after the deadline. Ctrl+C stops.`));
    kw.start((p) => console.log(`${p.ok ? c.mine("✓") : c.fail("✗")} ${new Date(p.at).toLocaleTimeString()} ${p.status ?? "no answer"} ${c.dim(`${p.ms} ms`)}`));
    await new Promise<void>((resolve) => process.once("SIGINT", () => (kw.stop(), resolve())));
  }
}

export async function readmeCommand(root: string, ctx: { infra: Infra; approver: Approver }): Promise<void> {
  const [map, status, context] = await Promise.all([buildMap(root), ctx.infra.status(), ctx.infra.context()]);
  const live = [...status.resources].reverse().find((r) => r.kind === "deployment" || (r.provider === "render" && r.kind === "service"));
  const md = readmeFor({ name: context.name, brief: loadBrief(root), map, env: status.env.map((e) => e.key), url: live?.url, scripts: context.scripts, language: context.language });
  const r = await writeReadme(root, md, ctx.approver);
  console.log(r.ok ? `${c.mine("✓")} ${r.message}` : c.dim(r.message));
}
