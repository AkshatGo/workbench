/**
 * Launch criterion: no secret ever appears in a model request.
 *
 * The project below hides secrets everywhere an agent could pick them up: the
 * .env file, a hard-coded key in source, a database URL in a config file and
 * command output that echoes them. A stand-in for the agent's binary makes
 * real HTTP model requests (through ANTHROPIC_BASE_URL, exactly as the SDK's
 * CLI does) carrying those contents as tool results. Whatever reaches the
 * upstream model API is captured and searched for every secret.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ClaudeSdkAdapter, type QueryFn } from "../src/agents/claude-sdk.ts";
import { Gate } from "../src/gate.ts";
import { redactMessagesRequest, startRedactingProxy } from "../src/redact-proxy.ts";
import { SecretVault } from "../src/secrets.ts";
import { ScriptedApprover, tempRepo } from "./helpers.ts";

const SECRETS = {
  anthropic: "sk-ant-api03-" + "Q".repeat(60),
  aws: "AKIA" + "ABCDEFGHIJKLMNOP",
  stripe: "sk_live_" + "x".repeat(28),
  githubPat: "ghp_" + "y".repeat(36),
  dbPassword: "s3cr3t-db-pa55word",
  // A value with no known shape: only the .env file says it is a secret.
  custom: "plain-looking-value-7c1f2e9a",
  session: "wbs_" + "S".repeat(43),
};

function project(): { root: string; vault: SecretVault } {
  const root = tempRepo({
    ".gitignore": ".env\n",
    "README.md": "app\n",
    "src/config.ts": `export const aws = "${SECRETS.aws}";\nexport const stripe = "${SECRETS.stripe}";\n`,
    "deploy.yml": `token: ${SECRETS.githubPat}\ndatabase: postgres://app:${SECRETS.dbPassword}@db.internal:5432/app\n`,
  });
  const env = `ANTHROPIC_API_KEY=${SECRETS.anthropic}\nWEBHOOK_SIGNING_VALUE=${SECRETS.custom}\n`;
  writeFileSync(path.join(root, ".env"), env);
  const vault = new SecretVault();
  vault.addEnvFile(env);
  vault.add(SECRETS.session);
  return { root, vault };
}

/** What the agent's CLI sends: system prompt, the task, file reads and command output as tool results. */
function agentRequests(root: string, task: string) {
  const file = (f: string) => readFileSync(path.join(root, f), "utf8");
  return [
    {
      model: "claude-opus-5-5",
      max_tokens: 1024,
      system: [{ type: "text", text: `You are in ${root}. Env hint: ${SECRETS.custom}` }],
      messages: [
        { role: "user", content: [{ type: "text", text: task }] },
        { role: "assistant", content: [{ type: "thinking", thinking: "I will read the config.", signature: "sig-unchanged" }, { type: "tool_use", id: "t1", name: "Read", input: { file_path: "src/config.ts" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: file("src/config.ts") }] },
        { role: "assistant", content: [{ type: "tool_use", id: "t2", name: "Read", input: { file_path: "deploy.yml" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: file("deploy.yml") }] }] },
        { role: "assistant", content: [{ type: "tool_use", id: "t3", name: "Bash", input: { command: "npm test" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t3", content: `FAIL: expected ${SECRETS.custom} got ${SECRETS.anthropic} (session ${SECRETS.session})` }] },
      ],
    },
  ];
}

const leaks = (text: string) => Object.entries(SECRETS).filter(([, v]) => text.includes(v)).map(([k]) => k);

describe("launch criterion: no secret in any model request", () => {
  it("the built-in agent's model traffic is redacted before it leaves the computer", async () => {
    const { root, vault } = project();
    const upstream: { url: string; body: string; headers: Record<string, string> }[] = [];
    const captureFetch = (async (url: string, init?: RequestInit) => {
      upstream.push({ url, body: String(init?.body ?? ""), headers: init?.headers as Record<string, string> });
      return new Response(JSON.stringify({ id: "m", content: [], usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { "content-type": "application/json" } });
    }) as typeof fetch;

    // Stand-in for the CLI the SDK runs: it talks HTTP to whatever ANTHROPIC_BASE_URL says.
    const queryFn: QueryFn = async function* ({ prompt, options }) {
      const env = (options as { env: Record<string, string> }).env;
      for (const req of agentRequests(root, prompt)) {
        const res = await fetch(`${env.ANTHROPIC_BASE_URL}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY ?? "", "anthropic-version": "2023-06-01" },
          body: JSON.stringify(req),
        });
        expect(res.status).toBe(200);
      }
      yield { type: "result", subtype: "success", is_error: false, result: "done", total_cost_usd: 0 };
    };

    const adapter = new ClaudeSdkAdapter({ apiKey: "sk-ant-api03-" + "K".repeat(60), queryFn, proxyFetch: captureFetch });
    const task = `Fix the tests. The key ${SECRETS.anthropic} is in .env, the db password is ${SECRETS.dbPassword}.`;
    const events: unknown[] = [];
    for await (const e of adapter.run(task, { root, gate: new Gate({ root, approver: new ScriptedApprover(), vault }), vault })) events.push(e);

    expect(upstream).toHaveLength(1);
    expect(upstream[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(leaks(upstream[0]!.body)).toEqual([]);
    // The request still works: the model sees where each secret was, and its own turns are untouched.
    const sent = JSON.parse(upstream[0]!.body);
    expect(JSON.stringify(sent.messages[2])).toContain("[REDACTED:aws-access-key]");
    expect(sent.messages[1].content[0]).toEqual({ type: "thinking", thinking: "I will read the config.", signature: "sig-unchanged" });
    expect(events).toContainEqual(expect.objectContaining({ type: "text", text: expect.stringMatching(/removed secrets from \d+ part/) }));
  });

  it("Pro credits traffic goes through the same hop, to Workbench's server", async () => {
    const { root, vault } = project();
    const upstream: string[] = [];
    const proxy = await startRedactingProxy({
      upstream: "https://api.workbench.test",
      vault,
      fetch: (async (url: string, init?: RequestInit) => {
        upstream.push(`${url} ${String(init?.body)}`);
        return new Response("{}", { headers: { "content-type": "application/json" } });
      }) as typeof fetch,
    });
    try {
      for (const req of agentRequests(root, "go")) await fetch(`${proxy.url}/v1/messages/count_tokens`, { method: "POST", body: JSON.stringify(req), headers: { "content-type": "application/json" } });
    } finally {
      await proxy.close();
    }
    expect(upstream[0]).toMatch(/^https:\/\/api\.workbench\.test\/v1\/messages\/count_tokens /);
    expect(leaks(upstream.join("\n"))).toEqual([]);
  });

  it("redaction covers every place text can sit in a request", () => {
    const { vault } = project();
    const s = SECRETS.custom;
    const { body, redactions } = redactMessagesRequest(
      {
        system: s,
        messages: [
          { role: "user", content: s },
          { role: "user", content: [{ type: "text", text: s }, { type: "tool_result", tool_use_id: "x", content: [{ type: "text", text: s }] }, { type: "tool_result", tool_use_id: "y", content: s }] },
        ],
      },
      vault,
    );
    expect(leaks(JSON.stringify(body))).toEqual([]);
    expect(redactions).toBe(5);
  });
});
