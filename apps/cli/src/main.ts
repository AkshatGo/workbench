import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import {
  agentRegistry,
  claudeCodeHook,
  evaluateCommand,
  findAgent,
  Gate,
  geminiHook,
  isRepo,
  listCheckpoints,
  openKeyStore,
  repoRoot,
  rollback,
  SecretVault,
  type AgentAdapter,
} from "@workbench/core";
import { buildMap, renderText } from "@workbench/map";
import { TerminalApprover } from "./approver.ts";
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
  .option("--accept-low", "accept low-risk steps without asking")
  .action(async (taskWords: string[], o: { agent?: string; dir: string; budget: string; model?: string; acceptLow?: boolean }) => {
    const task = taskWords.join(" ");
    const root = await projectRoot(o.dir);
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

    const gate = new Gate({ root, approver: new TerminalApprover({ autoAcceptLow: o.acceptLow }), vault });
    console.log(`${c.bold("Workbench")} ${c.dim("·")} ${agent.name} ${c.dim("·")} ${c.dim(root)}`);
    console.log(c.dim(`Task: ${task}`));

    const controller = new AbortController();
    process.once("SIGINT", () => controller.abort());
    let ok = false;
    for await (const e of agent.run(task, { root, gate, vault, budgetUsd: Number(o.budget), model: o.model, signal: controller.signal })) {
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
        case "card":
          break; // the approver already showed it
      }
    }
    const counts = gate.history.reduce<Record<string, number>>((m, card) => ((m[card.status] = (m[card.status] ?? 0) + 1), m), {});
    console.log(c.dim(`Steps: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ") || "none"}`));
    process.exitCode = ok ? 0 : 1;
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
