import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ClaudeSdkAdapter, type QueryFn } from "../src/agents/claude-sdk.ts";
import { OwnerStore } from "../src/owners.ts";
import { Ledger } from "../src/ledger.ts";
import { keyStepOf, listSessionRecords, PendingApprover, Session, type SessionEvent } from "../src/session.ts";
import type { CardAnswer } from "../src/types.ts";
import { ScriptedApprover, tempRepo } from "./helpers.ts";

/** A scripted agent that writes the given files through the PreToolUse hook. */
function writer(root: string, files: Record<string, string>, seen: { instructions?: string; denials: string[] }): QueryFn {
  return async function* ({ options }) {
    seen.instructions = JSON.stringify((options as any).systemPrompt);
    const hook = (options as any).hooks.PreToolUse[0].hooks[0];
    let i = 0;
    for (const [rel, content] of Object.entries(files)) {
      const out = await hook({ tool_name: "Write", tool_input: { file_path: path.join(root, rel), content }, tool_use_id: `t${i}` }, `t${i++}`, { signal: new AbortController().signal });
      const so = out.hookSpecificOutput;
      if (so.permissionDecision === "allow") {
        const input = so.updatedInput ?? { content };
        writeFileSync(path.join(root, rel), String(input.content));
      } else seen.denials.push(String(so.permissionDecisionReason));
    }
    yield { type: "result", subtype: "success", is_error: false, result: "ok", total_cost_usd: 0.01 };
  };
}

async function drain(s: Session): Promise<SessionEvent[]> {
  const out: SessionEvent[] = [];
  for await (const e of s.run()) out.push(e);
  return out;
}

describe("session modes", () => {
  it("Pilot accepts low-risk edits without a card, but always asks about code you own", async () => {
    const root = tempRepo({ "src/a.ts": "a\n", "src/core/b.ts": "b\n" });
    const owners = new OwnerStore(root);
    owners.set("src/core/", true);
    const seen = { denials: [] as string[] };
    const approver = new ScriptedApprover();
    const s = new Session("edit", {
      root,
      mode: "pilot",
      owners,
      approver,
      agent: new ClaudeSdkAdapter({ queryFn: writer(root, { "src/a.ts": "A\n", "src/core/b.ts": "B\n" }, seen) }),
    });
    await drain(s);
    expect(approver.seen.map((c) => c.files[0])).toEqual(["src/core/b.ts"]);
    expect(approver.seen[0]).toMatchObject({ owned: true, risk: "high" });
    expect(s.record.cards.map((c) => c.status)).toEqual(["auto", "accepted"]);
    expect(s.record.checkpoints).toHaveLength(1);
    expect((seen as any).instructions).toContain("Mode: Pilot");
  });

  it("Pair asks a question on key steps and keeps the answer for the Recap", async () => {
    const root = tempRepo({ "README.md": "x" });
    const approver = new ScriptedApprover();
    const seen = { denials: [] as string[] };
    const s = new Session("schema", { root, mode: "pair", approver, agent: new ClaudeSdkAdapter({ queryFn: writer(root, { "schema.ts": "t\n" }, seen) }) });
    await drain(s);
    const card = approver.seen[0]!;
    expect(card.keyStep).toBe("data model");
    expect(card.question).toBeTruthy();
    s.answerQuestion(card.id, "users and their docs");
    expect(s.record.answers).toEqual([{ cardId: card.id, question: card.question, answer: "users and their docs" }]);
    // The finished session is kept for the Recap, with where it started.
    const saved = listSessionRecords(root);
    expect(saved[0]).toMatchObject({ id: s.record.id, task: "schema", ok: true });
    expect(saved[0]!.startSha).toMatch(/^[0-9a-f]{40}$/);
  });

  it("skips key-step questions you already know, and all of them when questions are off", async () => {
    const root = tempRepo({ "README.md": "x" });
    const ledger = new Ledger(root);
    ledger.record("data model", "correct");
    expect(ledger.mastered("Data Model")).toBe(false);
    ledger.record("data model", "correct");
    expect(ledger.mastered("Data Model")).toBe(true);
    for (const opts of [{ ledger }, { questions: false }]) {
      const approver = new ScriptedApprover();
      const s = new Session("schema", { root, mode: "pair", approver, ...opts, agent: new ClaudeSdkAdapter({ queryFn: writer(root, { "schema.ts": `t${Math.random()}\n` }, { denials: [] }) }) });
      await drain(s);
      expect(approver.seen[0]!.question).toBeUndefined();
    }
  });

  it("\"I'll write it\" stops the agent from doing the step and tells it why", async () => {
    const root = tempRepo({ "README.md": "x" });
    const seen = { denials: [] as string[] };
    const s = new Session("x", {
      root,
      mode: "learn",
      approver: new ScriptedApprover(() => ({ kind: "self" })),
      agent: new ClaudeSdkAdapter({ queryFn: writer(root, { "algo.ts": "solution\n" }, seen) }),
    });
    await drain(s);
    expect(s.record.cards[0]!.status).toBe("self");
    expect(seen.denials[0]).toMatch(/write this step themselves/);
    expect((seen as any).instructions).toContain("WORKBENCH: your turn");
  });

  it("Edit applies the developer's version instead of the agent's", async () => {
    const root = tempRepo({ "README.md": "x" });
    const seen = { denials: [] as string[] };
    const s = new Session("x", {
      root,
      mode: "pair",
      approver: new ScriptedApprover(() => ({ kind: "edit", input: { content: "mine\n" } })),
      agent: new ClaudeSdkAdapter({ queryFn: writer(root, { "f.ts": "agent\n" }, seen) }),
    });
    await drain(s);
    expect(readFileSync(path.join(root, "f.ts"), "utf8")).toBe("mine\n");
  });
});

describe("PendingApprover", () => {
  it("parks a card until the UI answers, and rejects leftovers", async () => {
    const shown: string[] = [];
    const p = new PendingApprover((c) => shown.push(c.id));
    const card = { id: "c1", title: "t", what: "w", tool: "Write", risk: "low" as const, reason: "r", files: [], status: "pending" as const, createdAt: "" };
    const answer = p.review(card);
    expect(shown).toEqual(["c1"]);
    expect(p.pending()).toHaveLength(1);
    expect(p.answer("c1", { kind: "accept" })).toBe(true);
    expect(await answer).toEqual({ kind: "accept" });
    expect(p.answer("c1", { kind: "accept" })).toBe(false);
    const second = p.review({ ...card, id: "c2" });
    p.rejectAll("closed");
    expect((await second) as CardAnswer).toEqual({ kind: "reject", note: "closed" });
  });
});

describe("key steps and owners", () => {
  it("spots key steps from file paths", () => {
    expect(keyStepOf(["src/middleware.ts"])?.keyStep).toBe("auth");
    expect(keyStepOf(["app/models.py"])?.keyStep).toBe("data model");
    expect(keyStepOf(["src/lib/prompts.ts"])?.keyStep).toBe("prompt");
    expect(keyStepOf(["package.json"])?.keyStep).toBe("dependencies");
    expect(keyStepOf(["src/components/Button.tsx"])).toBeNull();
  });
  it("stores ownership in the repo", () => {
    const root = tempRepo();
    const o = new OwnerStore(root);
    o.set("src/a.ts", true);
    o.set("lib/", true);
    expect(new OwnerStore(root).isMine("lib/x/y.ts")).toBe(true);
    o.set("src/a.ts", false);
    expect(new OwnerStore(root).list()).toEqual(["lib/"]);
  });
});
