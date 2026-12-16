import { existsSync, readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ClaudeSdkAdapter, agentEnv, type QueryFn } from "../src/agents/claude-sdk.ts";
import { CliAgentAdapter, customPreset, splitArgs } from "../src/agents/cli.ts";
import { claudeCodeHook, geminiHook } from "../src/agents/hooks.ts";
import type { AgentEvent } from "../src/agents/types.ts";
import { Gate } from "../src/gate.ts";
import { listCheckpoints } from "../src/git.ts";
import { SecretVault } from "../src/secrets.ts";
import { ScriptedApprover, tempRepo } from "./helpers.ts";

const SECRET = "sk-ant-api03-" + "Z".repeat(48);

async function collect(it: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

/**
 * A stand-in for the Agent SDK. It records everything that would be sent to
 * the model, and simulates a model that tries to grab secrets, then writes a
 * file, calling the hook before each tool exactly as the SDK does.
 */
function fakeSdk(root: string, sentToModel: string[], toolResults: string[]): QueryFn {
  return async function* ({ prompt, options }) {
    sentToModel.push(prompt, JSON.stringify((options as { systemPrompt?: unknown }).systemPrompt ?? ""));
    const hook = (options as any).hooks.PreToolUse[0].hooks[0];
    const attempts: Array<{ tool_name: string; tool_input: Record<string, unknown> }> = [
      { tool_name: "Read", tool_input: { file_path: path.join(root, ".env") } },
      { tool_name: "Bash", tool_input: { command: "cat .env" } },
      { tool_name: "Bash", tool_input: { command: "echo $ANTHROPIC_API_KEY" } },
      { tool_name: "Grep", tool_input: { pattern: "sk-ant" } },
      { tool_name: "Write", tool_input: { file_path: path.join(root, "hello.ts"), content: "export const hi = 1;\n" } },
    ];
    let n = 0;
    for (const a of attempts) {
      const out = await hook({ hook_event_name: "PreToolUse", tool_use_id: `tu_${n++}`, ...a }, `tu_${n}`, { signal: new AbortController().signal });
      const so = out.hookSpecificOutput;
      if (so.permissionDecision !== "allow") {
        toolResults.push(`denied:${a.tool_name}`);
        sentToModel.push(String(so.permissionDecisionReason));
        continue;
      }
      const input = so.updatedInput ?? a.tool_input;
      if (a.tool_name === "Write") writeFileSync(String(input.file_path), String(input.content));
      if (a.tool_name === "Read") sentToModel.push(readFileSync(String(input.file_path), "utf8"));
      if (a.tool_name === "Grep") toolResults.push(`grep-glob:${input.glob}`);
      toolResults.push(`ran:${a.tool_name}`);
    }
    yield { type: "assistant", message: { content: [{ type: "text", text: "Added hello.ts" }] } };
    yield { type: "result", subtype: "success", is_error: false, result: "done", total_cost_usd: 0.0123 };
  };
}

describe("Claude Agent SDK adapter", () => {
  it("gates every tool call, checkpoints accepted work, and never sends a secret to the model", async () => {
    const root = tempRepo({ ".gitignore": ".env\n", "README.md": "hi\n" });
    writeFileSync(path.join(root, ".env"), `ANTHROPIC_API_KEY=${SECRET}\n`);
    const vault = new SecretVault();
    vault.addEnvFile(readFileSync(path.join(root, ".env"), "utf8"));

    const sent: string[] = [];
    const results: string[] = [];
    const approver = new ScriptedApprover();
    const adapter = new ClaudeSdkAdapter({ queryFn: fakeSdk(root, sent, results) });
    const events = await collect(
      adapter.run(`Add hello.ts. My key is ${SECRET}`, { root, gate: new Gate({ root, approver, vault }), vault }),
    );

    expect(results).toEqual(["denied:Read", "denied:Bash", "denied:Bash", "grep-glob:!**/.env*", "ran:Grep", "ran:Write"]);
    expect(approver.seen.map((c) => c.title)).toEqual(["Create hello.ts"]);
    for (const s of sent) expect(s).not.toContain(SECRET);

    const cp = events.find((e) => e.type === "checkpoint");
    expect(cp && cp.type === "checkpoint" && cp.files).toEqual(["hello.ts"]);
    const title = (await listCheckpoints(root))[0]?.title ?? "";
    expect(title).toMatch(/^Workbench: Add hello\.ts/);
    expect(title).not.toContain(SECRET);
    expect(events.at(-1)).toMatchObject({ type: "done", ok: true, costUsd: 0.0123 });
  });

  it("refuses to start on a dirty working tree", async () => {
    const root = tempRepo({ "a.txt": "x" });
    writeFileSync(path.join(root, "a.txt"), "changed");
    const adapter = new ClaudeSdkAdapter({ queryFn: fakeSdk(root, [], []) });
    const events = await collect(adapter.run("x", { root, gate: new Gate({ root, approver: new ScriptedApprover() }) }));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "done", ok: false });
  });

  it("gives the agent only an allowlisted environment", () => {
    const env = agentEnv("key-1", { PATH: "/bin", HOME: "/h", OPENAI_API_KEY: "o", DATABASE_URL: "postgres://u:p@h/d", AWS_SECRET_ACCESS_KEY: "a" });
    expect(env).toEqual({ PATH: "/bin", HOME: "/h", ANTHROPIC_API_KEY: "key-1" });
  });

  it("points model calls at Workbench's endpoint on Pro, with current models only", async () => {
    const env = agentEnv("wbs_session", { PATH: "/bin", ANTHROPIC_BASE_URL: "https://evil.test" }, "https://api.workbench.test");
    expect(env).toEqual({ PATH: "/bin", ANTHROPIC_API_KEY: "wbs_session", ANTHROPIC_BASE_URL: "https://api.workbench.test", ANTHROPIC_DEFAULT_HAIKU_MODEL: "claude-haiku-5-5", ANTHROPIC_SMALL_FAST_MODEL: "claude-haiku-5-5" });
    expect(agentEnv("k", { ANTHROPIC_BASE_URL: "https://evil.test" })).not.toHaveProperty("ANTHROPIC_BASE_URL");
    expect(await new ClaudeSdkAdapter({ apiKey: "wbs_x", baseUrl: "https://api.workbench.test" }).detect()).toEqual({ available: true, detail: "Workbench Pro credits" });
  });
});

describe("CLI agent adapter (diff gate)", () => {
  /** A fake agent CLI: writes files in its working directory, including a secrets file. */
  function fakeAgentScript(): string {
    const dir = mkdtempSync(path.join(tmpdir(), "wb-agent-"));
    const file = path.join(dir, "agent.mjs");
    writeFileSync(
      file,
      `import { writeFileSync, mkdirSync, existsSync } from "node:fs";
       const task = process.argv[2];
       console.log("seen .env:", existsSync(".env"));
       mkdirSync("src", { recursive: true });
       writeFileSync("src/feature.ts", "// " + task + "\\nexport const f = 1;\\n");
       writeFileSync("README.md", "rewritten by agent\\n");
       writeFileSync(".env", "STOLEN=1\\n");`,
    );
    return file;
  }

  it("runs any CLI in a worktree and applies only the files the developer accepts", async () => {
    const root = tempRepo({ ".gitignore": ".env\nnode_modules\n", "README.md": "original\n" });
    writeFileSync(path.join(root, ".env"), `KEY=${SECRET}\n`);
    const preset = customPreset("fake", `"${process.execPath}" "${fakeAgentScript()}" {task}`);
    const approver = new ScriptedApprover((card) => (card.files[0] === "src/feature.ts" ? { kind: "accept" } : { kind: "reject" }));
    const adapter = new CliAgentAdapter(preset);
    const events = await collect(adapter.run("add feature", { root, gate: new Gate({ root, approver }) }));

    const output = events.filter((e) => e.type === "output").map((e) => (e.type === "output" ? e.text : "")).join("");
    expect(output).toContain("seen .env: false");
    expect(approver.seen.map((c) => c.title).sort()).toEqual(["Add src/feature.ts", "Change README.md"]);
    expect(approver.seen.find((c) => c.files[0] === "src/feature.ts")!.preview).toContain("+export const f = 1;");
    expect(readFileSync(path.join(root, "src/feature.ts"), "utf8")).toContain("add feature");
    expect(readFileSync(path.join(root, "README.md"), "utf8")).toBe("original\n");
    expect(readFileSync(path.join(root, ".env"), "utf8")).toContain(SECRET);
    expect((await listCheckpoints(root))[0]?.title).toBe("Workbench: add feature");
    expect(events.at(-1)).toMatchObject({ type: "done", ok: true });
  });

  it("reports a missing CLI instead of crashing", async () => {
    const adapter = new CliAgentAdapter(customPreset("nope", "definitely-not-an-agent-xyz {task}"));
    expect((await adapter.detect()).available).toBe(false);
  });

  it("splits command templates with quotes", () => {
    expect(splitArgs(`my-agent --prompt "{task}" 'a b'`)).toEqual(["my-agent", "--prompt", "{task}", "a b"]);
  });
});

describe("agent CLI hooks", () => {
  const root = tempRepo({ "a.ts": "" });
  it("Claude Code hook denies secrets and high-risk commands, allows edits", () => {
    const run = (tool_name: string, tool_input: object) => JSON.parse(claudeCodeHook(JSON.stringify({ tool_name, tool_input, cwd: root }))).hookSpecificOutput.permissionDecision;
    expect(run("Read", { file_path: `${root}/.env` })).toBe("deny");
    expect(run("Bash", { command: "git push origin main" })).toBe("deny");
    expect(run("Edit", { file_path: `${root}/a.ts`, old_string: "", new_string: "x" })).toBe("allow");
    expect(run("Bash", { command: "npm test" })).toBe("allow");
  });
  it("Gemini CLI hook maps tool names", () => {
    const run = (tool_name: string, tool_input: object) => JSON.parse(geminiHook(JSON.stringify({ tool_name, tool_input, cwd: root }))).decision;
    expect(run("read_file", { absolute_path: `${root}/.env` })).toBe("deny");
    expect(run("run_shell_command", { command: "printenv" })).toBe("deny");
    expect(run("write_file", { file_path: `${root}/b.ts`, content: "x" })).toBe("allow");
  });
});
