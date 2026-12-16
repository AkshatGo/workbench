import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import {
  agentRegistry,
  applyDoctorFix,
  doctor,
  claudeCodeHook,
  evaluateCommand,
  findAgent,
  Gate,
  geminiHook,
  isRepo,
  listCheckpoints,
  openKeyStore,
  repoRoot,
  Ledger,
  rollback,
  SecretVault,
  Session,
  type AgentAdapter,
  type Mode,
} from "@workbench/core";
import { buildMap, renderText } from "@workbench/map";
import { IgnoreStore, KIND_LABEL, quarantine, scan, type Finding, type Fix } from "@workbench/cleanup";
import { applyTheme, deploy, designLint, Infra, meterText, providerById, shipCheck, THEMES, type ProviderId, type ShipItem } from "@workbench/infra";
import { activeSprint, anthropicModel, timerText, type Model } from "@workbench/coach";
import { TerminalApprover } from "./approver.ts";
import { ideaCommand, readmeCommand, recapCommand, sprintCommand } from "./loop.ts";
import { c, renderCard } from "./ui.ts";

const VERSION = "0.0.1";
const CONFIG_DIR = process.env.WORKBENCH_HOME ?? path.join(homedir(), ".workbench");

interface Config {
  /** Default agent id for `wb run`. */
  agent?: string;
  /** Custom agents: id -> command template with {task}. */
  agents?: Record<string, string>;
}

function readConfig(): Config {
  try {
    return JSON.parse(readFileSync(path.join(CONFIG_DIR, "config.json"), "utf8"));
  } catch {
    return {};
  }
}

/** The shell command external CLIs run to reach `wb hook`. */
function hookCommand(): string {
  const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bin/wb.mjs");
  return `"${process.execPath}" "${bin}" hook`;
}

async function agents(): Promise<AgentAdapter[]> {
  const cfg = readConfig();
  const ks = await openKeyStore({ dir: CONFIG_DIR });
  const apiKey = process.env.ANTHROPIC_API_KEY ?? (await ks.get("anthropic")) ?? undefined;
  return agentRegistry({ claude: { apiKey }, custom: cfg.agents, hookCommand: hookCommand() });
}

async function anthropicKey(): Promise<string | undefined> {
  const ks = await openKeyStore({ dir: CONFIG_DIR });
  return process.env.ANTHROPIC_API_KEY ?? (await ks.get("anthropic")) ?? undefined;
}

async function coachModel(): Promise<Model | null> {
  const k = await anthropicKey();
  return k ? anthropicModel(k) : null;
}

async function projectRoot(dir: string): Promise<string> {
  const abs = path.resolve(dir);
  if (!(await isRepo(abs))) {
    console.error(c.fail(`${abs} is not a git repository.`) + " Workbench uses git checkpoints so every step can be undone. Run `git init` and commit first.");
    process.exit(2);
  }
  return repoRoot(abs);
}

const program = new Command()
  .name("wb")
  .description("Workbench: build with any AI agent, step by step, and understand what lands in your project.")
  .version(VERSION);

program
  .command("map")
  .description("Draw the Build Map of a project: pages, API routes, data, AI, services, deploy")
  .argument("[dir]", "project folder", ".")
  .option("--json", "print the map as JSON")
  .action(async (dir: string, o: { json?: boolean }) => {
    const map = await buildMap(dir);
    console.log(o.json ? JSON.stringify(map, null, 2) : renderText(map));
  });

program
  .command("agents")
  .description("List the agents Workbench can drive, and which are installed")
  .action(async () => {
    const list = await agents();
    const def = readConfig().agent ?? "claude-sdk";
    for (const a of list) {
      const d = await a.detect();
      const status = d.available ? c.mine("ready") : c.dim("not found");
      const control = a.control === "tool" ? "gates every tool call" : a.control === "tool+diff" ? "gates tool calls + reviews the diff" : "reviews the diff";
      console.log(`${a.id === def ? "●" : " "} ${a.id.padEnd(12)} ${status.padEnd(20)} ${a.name.padEnd(28)} ${c.dim(control)}${d.version ? c.dim(`  ${d.version}`) : ""}${!d.available && d.detail ? c.dim(`  (${d.detail})`) : ""}`);
    }
    console.log(c.dim(`\nAdd your own: put {"agents": {"my-agent": "my-agent --prompt {task}"}} in ${path.join(CONFIG_DIR, "config.json")}`));
  });

program
  .command("run")
  .description("Give an agent a task; review every step it proposes before it lands")
  .argument("<task...>", "what you want done, in plain words")
  .option("-a, --agent <id>", "agent to use (see `wb agents`)")
  .option("-C, --dir <dir>", "project folder", ".")
  .option("--budget <usd>", "stop when estimated spend passes this (Claude SDK)", "2")
  .option("--model <model>", "model for the Claude SDK agent")
  .option("--accept-low", "accept low-risk steps without asking (Pilot mode)")
  .option("--mode <mode>", "pilot, pair (default) or learn")
  .action(async (taskWords: string[], o: { agent?: string; dir: string; budget: string; model?: string; acceptLow?: boolean; mode?: string }) => {
    const task = taskWords.join(" ");
    const root = await projectRoot(o.dir);
    const health = await doctor(root);
    if (health.blocked) {
      for (const i of health.items.filter((x) => x.blocks && x.status === "fail")) console.error(c.fail(i.detail));
      console.error("Run wb doctor to see how to fix it.");
      process.exit(2);
    }
    const fails = health.items.filter((i) => i.status === "fail");
    if (fails.length) console.log(c.warn(`Setup: ${fails.map((i) => i.title).join(", ")} need fixing, so checks may not run. wb doctor --fix`));
    const list = await agents();
    const id = o.agent ?? readConfig().agent ?? "claude-sdk";
    const agent = findAgent(list, id);
    if (!agent) {
      console.error(c.fail(`Unknown agent "${id}".`) + ` Known: ${list.map((a) => a.id).join(", ")}`);
      process.exit(2);
    }
    const d = await agent.detect();
    if (!d.available) {
      console.error(c.fail(`${agent.name} is not available: ${d.detail ?? "not installed"}.`));
      process.exit(2);
    }

    // Secrets Workbench knows about are redacted from everything it shows or sends.
    const vault = new SecretVault();
    for (const f of [".env", ".env.local", ".env.development", ".env.production"]) {
      const p = path.join(root, f);
      if (existsSync(p)) vault.addEnvFile(readFileSync(p, "utf8"));
    }
    vault.add(process.env.ANTHROPIC_API_KEY);

    // A session keeps the record the Recap reads, and applies the mode, ownership and sprint settings.
    const mode = (o.acceptLow ? "pilot" : o.mode ?? "pair") as Mode;
    if (!["pilot", "pair", "learn"].includes(mode)) {
      console.error(c.fail(`Unknown mode "${mode}".`) + " Use pilot, pair or learn.");
      process.exit(2);
    }
    const sprint = activeSprint(root);
    let session: Session | null = null;
    const approver = new TerminalApprover({ autoAcceptLow: o.acceptLow, onAnswer: (id, a) => session?.answerQuestion(id, a) });
    const controller = new AbortController();
    process.once("SIGINT", () => controller.abort());
    session = new Session(task, { root, agent, mode, approver, vault, budgetUsd: Number(o.budget), model: o.model, signal: controller.signal, ledger: new Ledger(root), questions: !(sprint && !sprint.questions) });
    console.log(`${c.bold("Workbench")} ${c.dim("·")} ${agent.name} ${c.dim("·")} ${mode} ${c.dim("·")} ${c.dim(root)}${sprint ? c.warn(`  sprint: ${timerText(sprint)}`) : ""}`);
    console.log(c.dim(`Task: ${task}`));

    let ok = false;
    for await (const e of session.run()) {
      switch (e.type) {
        case "text":
          console.log(`\n${c.agent("●")} ${e.text}`);
          break;
        case "output":
          process.stdout.write(c.dim(e.text));
          break;
        case "cost":
          console.log(c.dim(`  spend so far: $${e.usd.toFixed(4)}`));
          break;
        case "checkpoint":
          console.log(`\n${c.mine("✓ checkpoint")} ${e.sha.slice(0, 8)}  ${e.files.join(", ")}  ${c.dim(`(undo: wb undo ${e.sha.slice(0, 8)})`)}`);
          break;
        case "done":
          ok = e.ok;
          console.log(`\n${e.ok ? c.mine("Done.") : c.fail("Stopped.")} ${e.summary}${e.costUsd ? c.dim(`  ($${e.costUsd.toFixed(4)})`) : ""}`);
          break;
        default:
          break; // cards: the approver already showed them
      }
    }
    const counts = session.record.cards.reduce<Record<string, number>>((m, card) => ((m[card.status] = (m[card.status] ?? 0) + 1), m), {});
    console.log(c.dim(`Steps: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ") || "none"}`));
    if (session.record.checkpoints.length) console.log(c.dim("Close the loop: wb recap"));
    process.exitCode = ok ? 0 : 1;
  });

const FIX_LABEL: Record<Fix["type"], string> = { "delete-file": "delete file", "remove-lines": "remove lines", unexport: "make private", "remove-dependency": "remove package" };
const CONF_LABEL = { high: c.mine("high  "), medium: c.warn("medium"), low: c.dim("low   ") } as const;

program
  .command("clean")
  .description("Find junk (unused files, packages and code, AI leftovers, debug prints, stubs) and clean it safely")
  .option("-C, --dir <dir>", "project folder", ".")
  .option("--json", "print findings as JSON")
  .option("--fix <ids...>", "apply these findings on a branch, run your tests and build, merge only if they pass")
  .option("--fix-safe", "apply every high-confidence fix that is not in code you marked as yours")
  .option("--ignore <ids...>", "do not raise these findings again")
  .action(async (o: { dir: string; json?: boolean; fix?: string[]; fixSafe?: boolean; ignore?: string[] }) => {
    const root = await projectRoot(o.dir);
    const result = await scan(root);
    const pick = (ids: string[]) =>
      ids.map((id) => {
        const hits = result.findings.filter((f) => f.id.startsWith(id));
        if (hits.length !== 1) {
          console.error(c.fail(hits.length ? `${id} matches ${hits.length} findings; use more characters.` : `${id} is not a current finding.`) + " Run `wb clean` to see them.");
          process.exit(2);
        }
        return hits[0]!;
      });

    if (o.ignore?.length) {
      const store = new IgnoreStore(root);
      for (const f of pick(o.ignore)) {
        store.add(f.id, f.title);
        console.log(`${c.dim("ignored")} ${f.title}`);
      }
      return;
    }

    if (o.fix?.length || o.fixSafe) {
      const chosen = o.fixSafe ? result.findings.filter((f) => f.fix && f.confidence === "high" && !f.owned) : pick(o.fix!);
      if (chosen.length === 0) {
        console.log(c.dim("Nothing safe to fix automatically."));
        return;
      }
      console.log(`${c.bold("Cleanup")} ${c.dim("·")} ${chosen.length} fix${chosen.length === 1 ? "" : "es"} on a separate branch first`);
      const q = await quarantine(root, chosen, {
        onEvent: (e) => {
          if (e.type === "applied") for (const s of e.report.skipped) console.log(`  ${c.warn("skipped")} ${s.finding.title} ${c.dim(`(${s.reason})`)}`);
          else if (e.type === "check-start") process.stdout.write(`  ${c.dim("running")} ${e.command} … `);
          else if (e.type === "check-done") console.log(e.result.ok ? c.mine(`passed ${c.dim(`${(e.result.ms / 1000).toFixed(1)}s`)}`) : c.fail("failed"));
          else if (e.type === "baseline") console.log(`  ${c.dim(`checking whether ${e.name} failed before the cleanup too …`)}`);
        },
      }).catch((err: Error) => {
        console.error(c.fail(err.message));
        process.exit(2);
      });
      for (const r of q.checks.filter((r) => !r.ok)) {
        console.log(`\n${r.failedBefore ? c.warn(`${r.name} was already failing before the cleanup, so it did not block the merge.`) : c.fail(`${r.name} output:`)}`);
        if (!r.failedBefore) console.log(c.dim(r.tail));
      }
      const mark = q.status === "merged" ? c.mine("✓ merged") : q.status === "failed" ? c.fail("✗ not merged") : c.dim("nothing to do");
      console.log(`\n${mark} ${q.message}${q.status === "merged" && q.sha ? c.dim(`  (undo: wb undo ${q.sha.slice(0, 8)})`) : ""}`);
      process.exitCode = q.status === "failed" ? 1 : 0;
      return;
    }

    if (o.json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    console.log(`${c.bold("Cleanup")} ${c.dim("·")} ${result.junkCount} to clean ${c.dim(`· ${result.findings.length} findings · ${result.ms} ms`)}`);
    if (!result.findings.length) console.log(c.mine("Nothing to clean."));
    const groups = new Map<Finding["kind"], Finding[]>();
    for (const f of result.findings) groups.set(f.kind, [...(groups.get(f.kind) ?? []), f]);
    for (const [kind, list] of groups) {
      console.log(`\n${c.bold(KIND_LABEL[kind].toUpperCase())} ${c.dim(String(list.length))}`);
      for (const f of list) {
        const where = f.file ? c.dim(`${f.file}${f.line ? `:${f.line}` : ""}`) : "";
        console.log(`  ${c.dim(f.id.slice(0, 7))}  ${CONF_LABEL[f.confidence]}  ${f.agentMade ? c.agent("agent ") : ""}${f.owned ? c.mine("yours ") : ""}${f.title}  ${f.fix ? c.dim(`[${FIX_LABEL[f.fix.type]}]`) : ""}`);
        console.log(`  ${" ".repeat(7)}  ${" ".repeat(6)}  ${c.dim(f.evidence)}${where && !f.title.includes(f.file!) ? "  " + where : ""}`);
      }
    }
    for (const s of result.skipped) console.log(c.warn(`\n${s.tool} did not run: `) + c.dim(s.reason));
    if (result.findings.some((f) => f.fix)) console.log(c.dim(`\nClean: wb clean --fix <id> …   or   wb clean --fix-safe   ·   Keep: wb clean --ignore <id>`));
  });

async function infraFor(root: string, approver = new TerminalApprover()): Promise<Infra> {
  return new Infra({ root, keys: await openKeyStore({ dir: CONFIG_DIR }), approver });
}

const SHIP_MARK = { pass: c.mine("✓"), warn: c.warn("!"), fail: c.fail("✗"), skip: c.dim("–") } as const;
const printShip = (i: ShipItem) => {
  console.log(`${SHIP_MARK[i.status]} ${i.title.padEnd(38)} ${c.dim(i.detail)}`);
  if (i.fix && i.status !== "pass") console.log(`  ${" ".repeat(38)} ${i.status === "fail" ? c.fail("→") : c.warn("→")} ${i.fix}`);
};

program
  .command("doctor")
  .description("Check git, Node, the package manager, uv and Python for this project on this machine; --fix offers each fix as a card")
  .option("--fix", "offer a fix for each problem, one card at a time")
  .option("-C, --dir <dir>", "project folder (outside a repo, checks only the machine)", ".")
  .action(async (o: { fix?: boolean; dir: string }) => {
    const abs = path.resolve(o.dir);
    const root = (await isRepo(abs).catch(() => false)) ? await repoRoot(abs) : null;
    const mark = { ok: c.mine("✓"), warn: c.warn("!"), fail: c.fail("✗"), skip: c.dim("–") } as const;
    const print = (r: Awaited<ReturnType<typeof doctor>>) => {
      for (const i of r.items) {
        console.log(`${mark[i.status]} ${i.title.padEnd(26)} ${c.dim(i.detail)}`);
        if (i.status !== "ok" && i.fix && !o.fix) console.log(`  ${" ".repeat(26)} ${c.dim("→")} ${i.fix.kind === "command" ? i.fix.commands.map((x) => x.join(" ")).join(" && ") : i.fix.text.replace(/\n/g, " ; ")}`);
      }
    };
    let report = await doctor(root);
    print(report);
    if (o.fix) {
      const approver = new TerminalApprover();
      for (const item of report.items.filter((i) => i.status !== "ok" && i.fix)) {
        if (item.fix!.kind === "manual") {
          console.log(`\n${c.warn(item.title)}: do this yourself:\n${item.fix!.text}${item.fix!.url ? `\n${item.fix!.url}` : ""}`);
          continue;
        }
        const r = await applyDoctorFix(root, item, { approver, onData: (stream, t) => (stream === "stderr" ? process.stderr : process.stdout).write(c.dim(t)) });
        console.log(r.ok ? `${c.mine("✓")} ${r.message}` : `${c.fail("✗")} ${r.message}`);
      }
      report = await doctor(root);
      console.log("");
      print(report);
    }
    const fails = report.items.filter((i) => i.status === "fail").length;
    console.log(`\n${fails ? c.fail(`${fails} to fix.`) + (o.fix ? "" : " Run wb doctor --fix to fix them with a card each.") : c.mine("Ready.")}`);
    process.exitCode = fails ? 1 : 0;
  });

program
  .command("infra")
  .description("Show connected accounts, what was provisioned, env vars and the next steps")
  .option("-C, --dir <dir>", "project folder", ".")
  .action(async (o: { dir: string }) => {
    const root = await projectRoot(o.dir);
    const s = await (await infraFor(root)).status();
    console.log(c.bold("ACCOUNTS"));
    for (const p of s.providers) console.log(`  ${p.connected ? c.mine("●") : c.dim("○")} ${p.info.name.padEnd(26)} ${p.connected ? (p.account ?? "") : c.dim(`wb connect ${p.info.id}`)}  ${c.dim(p.info.freeTier)}`);
    console.log(c.bold("\nRESOURCES"));
    if (!s.resources.length) console.log(c.dim("  none yet"));
    for (const r of s.resources) console.log(`  ${r.provider.padEnd(8)} ${r.kind.padEnd(11)} ${r.name}  ${c.dim(r.url ?? "")}`);
    console.log(c.bold(`\nENV`) + c.dim(`  (values in ${s.envFile}, never shown)`));
    if (!s.env.length) console.log(c.dim("  the code reads no env vars"));
    for (const e of s.env) console.log(`  ${e.key.padEnd(28)} local ${e.local ? c.mine("set") : c.warn("missing")}   host ${e.host === null ? c.dim("–") : e.host ? c.mine("set") : c.fail("missing")}`);
    console.log(c.bold("\nNEXT STEPS"));
    if (!s.plans.length) console.log(c.dim("  nothing to provision"));
    for (const p of s.plans) console.log(`  ${c.agent("○")} ${p.title}  ${c.dim(p.id)}`);
    if (s.plans.length) console.log(c.dim("\nRun them (one card each): wb provision"));
  });

program
  .command("connect")
  .description("Connect an account (github, neon, vercel, render): checks the token, then keeps it in the OS keychain")
  .argument("<provider>")
  .option("-C, --dir <dir>", "project folder", ".")
  .action(async (id: string, o: { dir: string }) => {
    const p = providerById(id);
    if (!p?.info.token) {
      console.error(c.fail(`Unknown account "${id}".`) + " Use github, neon, vercel or render.");
      process.exit(2);
    }
    console.log(c.dim(`Make a token at ${p.info.token.url} (${p.info.token.scopes}).`));
    let value = "";
    if (process.stdin.isTTY) {
      process.stdout.write(`Paste the ${p.info.name} token (input hidden), then press Enter: `);
      value = await readHidden();
    } else for await (const chunk of process.stdin) value += chunk;
    const root = await projectRoot(o.dir);
    try {
      const account = await (await infraFor(root)).connect(id as ProviderId, value);
      console.log(`${c.mine("✓ connected")} ${p.info.name} as ${account.name}`);
    } catch (e) {
      console.error(c.fail((e as Error).message));
      process.exit(1);
    }
  });

program
  .command("provision")
  .description("Create what the project needs (repo, database, secrets, host), one card per step")
  .argument("[ids...]", "only these steps (see `wb infra`)")
  .option("-C, --dir <dir>", "project folder", ".")
  .action(async (ids: string[], o: { dir: string }) => {
    const root = await projectRoot(o.dir);
    const infra = await infraFor(root);
    const results = await infra.provision(ids.length ? ids : undefined);
    if (!results.length) console.log(c.dim("Nothing to provision."));
    for (const r of results) console.log(`${r.ok ? c.mine("✓") : c.dim("–")} ${r.summary}`);
  });

program
  .command("meter")
  .description("Usage against each free tier")
  .option("-C, --dir <dir>", "project folder", ".")
  .action(async (o: { dir: string }) => {
    const meters = await (await infraFor(await projectRoot(o.dir))).meter();
    if (!meters.length) console.log(c.dim("No connected services with usage to show."));
    for (const m of meters) {
      const pct = m.used / m.limit;
      const bar = "█".repeat(Math.min(20, Math.round(pct * 20))).padEnd(20, "·");
      const tone = pct >= 1 ? c.fail : pct >= 0.8 ? c.warn : c.mine;
      console.log(`${m.label.padEnd(26)} ${tone(bar)} ${meterText(m).slice(m.label.length + 1)}`);
    }
  });

program
  .command("ship")
  .description("Check everything before real users see this version: secrets, env, install, tests, build, design, free tiers")
  .option("-C, --dir <dir>", "project folder", ".")
  .option("--quick", "skip running tests and build")
  .action(async (o: { dir: string; quick?: boolean }) => {
    const root = await projectRoot(o.dir);
    const report = await shipCheck(await infraFor(root), {
      quick: o.quick,
      onEvent: (e) => {
        if (e.type === "item") printShip(e.item);
        else if (e.type === "check-start") process.stdout.write(c.dim(`  running ${e.command} …\r`));
      },
    });
    console.log(`\n${report.ready ? c.mine("Ready to ship.") : c.fail("Not ready:")} ${report.ready ? "" : `${report.items.filter((i) => i.status === "fail").length} to fix first.`}`);
    process.exitCode = report.ready ? 0 : 1;
  });

program
  .command("deploy")
  .description("Ship check, then one card to put this commit live on Vercel")
  .option("-C, --dir <dir>", "project folder", ".")
  .action(async (o: { dir: string }) => {
    const root = await projectRoot(o.dir);
    const infra = await infraFor(root);
    const r = await deploy(infra, {
      approver: new TerminalApprover(),
      onEvent: (e) => {
        if (e.type === "pushing") console.log(c.dim(`pushing ${e.branch} …`));
        if (e.type === "state") console.log(c.dim(`host: ${e.status.state.toLowerCase()}`));
      },
    });
    console.log(r.ok ? `${c.mine("✓ live")} ${r.url}` : c.fail(r.message));
    process.exitCode = r.ok ? 0 : 1;
  });

program
  .command("design")
  .description("Design lint: the generic-AI look and accessibility mistakes, with why each matters")
  .option("-C, --dir <dir>", "project folder", ".")
  .option("--json", "print findings as JSON")
  .action(async (o: { dir: string; json?: boolean }) => {
    const found = designLint(await projectRoot(o.dir));
    if (o.json) return void console.log(JSON.stringify(found, null, 2));
    if (!found.length) console.log(c.mine("No design problems found."));
    for (const f of found) {
      console.log(`${f.severity === "error" ? c.fail("error") : c.warn("warn ")} ${c.dim(`${f.file}:${f.line}`)}  ${f.message}`);
      console.log(`      ${c.dim("→ " + f.fix)}`);
    }
    process.exitCode = found.some((f) => f.severity === "error") ? 1 : 0;
  });

const theme = program.command("theme").description("Starter themes with a point of view; every text colour passes WCAG AA");
theme
  .command("list")
  .action(() => {
    for (const t of THEMES) console.log(`${c.bold(t.id.padEnd(9))} ${t.idea}  ${c.dim(`${t.fonts.head} / ${t.fonts.body} / ${t.fonts.mono}`)}`);
  });
theme
  .command("apply")
  .argument("<id>")
  .option("-C, --dir <dir>", "project folder", ".")
  .action(async (id: string, o: { dir: string }) => {
    const r = await applyTheme(await projectRoot(o.dir), id, new TerminalApprover());
    console.log(r.ok ? `${c.mine("✓")} ${r.message}` : c.fail(r.message));
    process.exitCode = r.ok ? 0 : 1;
  });

program
  .command("idea")
  .description("Idea Room: compare up to three ideas on value and effort, pick one, leave with a brief and a first slice")
  .argument("[ideas...]", "your ideas, each in quotes; none and Workbench suggests some")
  .option("--hours <n>", "hours you can put in before the first slice should work")
  .option("--skills <text>", "what you are comfortable with")
  .option("--stack <js|py|either>", "language")
  .option("--pick <a|b|c>", "the idea to go with, without asking")
  .option("--new <folder>", "start a new project folder from the brief")
  .option("--no-ai", "score and write the brief yourself")
  .option("-C, --dir <dir>", "project folder (in a repo, the room asks what to build next)", ".")
  .action(async (ideas: string[], o: { hours?: string; skills?: string; stack?: string; pick?: string; new?: string; ai: boolean; dir: string }) => {
    const abs = path.resolve(o.dir);
    const root = !o.new && (await isRepo(abs)) ? await repoRoot(abs) : null;
    try {
      await ideaCommand(ideas, o, { root, model: await coachModel(), approver: new TerminalApprover() });
    } catch (e) {
      console.error(c.fail((e as Error).message));
      process.exit(1);
    }
  });

program
  .command("recap")
  .description("End a session: what changed on the map, two or three questions about your code, notes in NOTES.md")
  .option("--since <commit>", "recap from this commit instead of the last session's start")
  .option("--no-questions", "skip the questions")
  .option("--save", "add to NOTES.md without asking")
  .option("-C, --dir <dir>", "project folder", ".")
  .action(async (o: { since?: string; questions: boolean; save?: boolean; dir: string }) => {
    const root = await projectRoot(o.dir);
    const vault = new SecretVault();
    for (const f of [".env", ".env.local"]) if (existsSync(path.join(root, f))) vault.addEnvFile(readFileSync(path.join(root, f), "utf8"));
    try {
      await recapCommand(root, o, { model: await coachModel(), vault });
    } catch (e) {
      console.error(c.fail((e as Error).message));
      process.exit(1);
    }
  });

program
  .command("sprint")
  .description("Sprint mode for a deadline: timer, scope cutter, questions off, keep-warm. start | status | cut | warm | stop")
  .argument("[action]", "start, status, cut, warm or stop", "status")
  .option("--until <when>", "deadline: 18:00, 3h, 90m or an ISO date")
  .option("--questions", "keep Recap and Pair questions on during the sprint")
  .option("--no-warm", "do not keep the live app warm")
  .option("-C, --dir <dir>", "project folder", ".")
  .action(async (action: string, o: { until?: string; questions?: boolean; warm?: boolean; dir: string }) => {
    const root = await projectRoot(o.dir);
    try {
      await sprintCommand(root, action, o, { infra: await infraFor(root), approver: new TerminalApprover() });
    } catch (e) {
      console.error(c.fail((e as Error).message));
      process.exit(1);
    }
  });

program
  .command("readme")
  .description("Write README.md with the Build Map as its architecture diagram (shown as a card first)")
  .option("-C, --dir <dir>", "project folder", ".")
  .action(async (o: { dir: string }) => {
    const root = await projectRoot(o.dir);
    await readmeCommand(root, { infra: await infraFor(root), approver: new TerminalApprover() });
  });

program
  .command("host")
  .description("Where the app runs: vercel or render. With no argument, shows the current host")
  .argument("[host]")
  .option("-C, --dir <dir>", "project folder", ".")
  .action(async (host: string | undefined, o: { dir: string }) => {
    const root = await projectRoot(o.dir);
    const infra = await infraFor(root);
    if (!host) {
      const s = await infra.status();
      console.log(`${s.host === "vercel" ? "Vercel" : "Render"} ${c.dim(s.hostChosen ? "(your choice)" : "(picked for this framework; change it with wb host render|vercel)")}`);
      return;
    }
    if (host !== "vercel" && host !== "render") {
      console.error(c.fail(`Unknown host "${host}".`) + " Use vercel or render.");
      process.exit(2);
    }
    try {
      await infra.setHost(host);
      console.log(`${c.mine("✓")} This project deploys to ${host === "vercel" ? "Vercel" : "Render"}. ${c.dim("See the steps: wb infra")}`);
    } catch (e) {
      console.error(c.fail((e as Error).message));
      process.exit(1);
    }
  });

program
  .command("check")
  .description("Ask the permission gate what it would do with a shell command")
  .argument("<command...>")
  .action((words: string[]) => {
    const d = evaluateCommand(words.join(" "));
    const label = d.kind === "allow" ? c.mine("allow") : d.kind === "ask" ? c.warn("ask") : c.fail("deny");
    console.log(`${label}  ${d.risk} risk  ${c.dim(d.reason)}`);
  });

program
  .command("log")
  .description("List the steps Workbench committed, newest first")
  .option("-C, --dir <dir>", "project folder", ".")
  .action(async (o: { dir: string }) => {
    const root = await projectRoot(o.dir);
    const cps = await listCheckpoints(root);
    if (!cps.length) console.log(c.dim("No Workbench steps yet."));
    for (const cp of cps) console.log(`${c.mine(cp.sha.slice(0, 8))}  ${cp.date.slice(0, 16).replace("T", " ")}  ${cp.title}`);
  });

program
  .command("undo")
  .description("Undo one step by adding a revert commit (history is never rewritten)")
  .argument("<sha>")
  .option("-C, --dir <dir>", "project folder", ".")
  .action(async (sha: string, o: { dir: string }) => {
    const root = await projectRoot(o.dir);
    const cps = await listCheckpoints(root, 500);
    const cp = cps.find((x) => x.sha.startsWith(sha));
    if (!cp) {
      console.error(c.fail(`${sha} is not a Workbench step.`) + " See `wb log`.");
      process.exit(2);
    }
    const head = await rollback(root, cp.sha);
    console.log(`${c.mine("✓ undone")} ${cp.title} ${c.dim(`(revert commit ${head.slice(0, 8)})`)}`);
  });

const key = program.command("key").description("Manage your Anthropic API key (stored in the OS keychain)");
key
  .command("set")
  .description("Save your Anthropic API key; reads it from stdin so it never appears in shell history")
  .action(async () => {
    const ks = await openKeyStore({ dir: CONFIG_DIR });
    let value = "";
    if (process.stdin.isTTY) {
      process.stdout.write("Paste your Anthropic API key (input hidden), then press Enter: ");
      value = await readHidden();
    } else {
      for await (const chunk of process.stdin) value += chunk;
    }
    value = value.trim();
    if (!/^sk-ant-/.test(value)) {
      console.error(c.fail("That does not look like an Anthropic API key (sk-ant-…)."));
      process.exit(2);
    }
    await ks.set("anthropic", value);
    console.log(`${c.mine("✓ saved")} ${c.dim(`(${ks.backend === "file" ? `file in ${CONFIG_DIR}, readable only by you` : ks.backend})`)}`);
  });
key
  .command("status")
  .action(async () => {
    const ks = await openKeyStore({ dir: CONFIG_DIR });
    const v = await ks.get("anthropic");
    console.log(v ? `${c.mine("set")} sk-ant-…${v.slice(-4)} ${c.dim(`(${ks.backend})`)}` : c.dim("not set"));
  });
key
  .command("clear")
  .action(async () => {
    const ks = await openKeyStore({ dir: CONFIG_DIR });
    await ks.delete("anthropic");
    console.log(c.mine("✓ cleared"));
  });

program
  .command("hook")
  .description("(used by agent CLIs) answer a pre-tool hook on stdin")
  .argument("<agent>", "claude | gemini")
  .action(async (agent: string) => {
    let input = "";
    for await (const chunk of process.stdin) input += chunk;
    try {
      const out = agent === "gemini" ? geminiHook(input) : claudeCodeHook(input);
      process.stdout.write(out);
    } catch (e) {
      // Fail closed: a broken hook must block, not allow.
      process.stderr.write(`Workbench hook error: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(2);
    }
  });

program
  .command("demo-card", { hidden: true })
  .action(() => {
    console.log(
      renderCard({
        id: "a1b2c3d4",
        title: "Edit src/app/api/ask/route.ts",
        what: "Add a rate limit before calling the model",
        tool: "Edit",
        risk: "low",
        reason: "changes a file",
        files: ["src/app/api/ask/route.ts"],
        preview: "--- a/route.ts\n+++ b/route.ts\n@@ -1,2 +1,3 @@\n import { answer } from '@/lib/rag';\n+import { limit } from '@/lib/limit';\n export async function POST(req: Request) {",
        status: "pending",
        createdAt: new Date().toISOString(),
      }),
    );
  });

function readHidden(): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    let value = "";
    stdin.setRawMode(true);
    stdin.resume();
    const onData = (b: Buffer) => {
      const s = b.toString("utf8");
      for (const ch of s) {
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          return resolve(value);
        }
        if (ch === "\u0003") process.exit(130);
        if (ch === "\u007f") value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

await program.parseAsync(process.argv);
