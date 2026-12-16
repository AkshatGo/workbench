import { describe, expect, it } from "vitest";
import { Gate } from "../src/gate.ts";
import { SecretVault } from "../src/secrets.ts";
import { ScriptedApprover, tempRepo } from "./helpers.ts";

describe("gate", () => {
  const root = tempRepo({ "src/a.ts": "const a = 1;\n" });

  it("shows a card with a diff for a write and returns the developer's answer", async () => {
    const approver = new ScriptedApprover(() => ({ kind: "reject", note: "use a constant" }));
    const gate = new Gate({ root, approver });
    const r = await gate.check({ tool: "Edit", input: { file_path: `${root}/src/a.ts`, old_string: "const a = 1;", new_string: "const a = 2;" } });
    expect(r.allowed).toBe(false);
    expect(r.message).toContain("use a constant");
    expect(approver.seen).toHaveLength(1);
    expect(approver.seen[0]!.files).toEqual(["src/a.ts"]);
    expect(approver.seen[0]!.preview).toContain("+const a = 2;");
    expect(r.card.status).toBe("rejected");
  });

  it("does not ask for allowed or denied calls", async () => {
    const approver = new ScriptedApprover();
    const gate = new Gate({ root, approver });
    expect((await gate.check({ tool: "Read", input: { file_path: "src/a.ts" } })).allowed).toBe(true);
    expect((await gate.check({ tool: "Bash", input: { command: "sudo rm x" } })).allowed).toBe(false);
    expect(approver.seen).toHaveLength(0);
    expect(gate.history.map((c) => c.status)).toEqual(["auto", "denied"]);
  });

  it("asks once per tool-use id even when checked twice", async () => {
    const approver = new ScriptedApprover();
    const gate = new Gate({ root, approver });
    const call = { tool: "Write", input: { file_path: `${root}/b.ts`, content: "x" } };
    await Promise.all([gate.check(call, "tu_1"), gate.check(call, "tu_1")]);
    expect(approver.seen).toHaveLength(1);
  });

  it("redacts secrets from cards", async () => {
    const vault = new SecretVault();
    vault.add("super-secret-value-123");
    const approver = new ScriptedApprover();
    const gate = new Gate({ root, approver, vault });
    await gate.check({ tool: "Write", input: { file_path: `${root}/c.ts`, content: "const k = 'super-secret-value-123';\n" } });
    expect(approver.seen[0]!.preview).not.toContain("super-secret-value-123");
  });
});

describe("editable proposals", () => {
  const root = tempRepo({ "a.ts": "x\n" });
  it("carries the full proposed text so an edit never truncates the file", async () => {
    const approver = new ScriptedApprover();
    const gate = new Gate({ root, approver });
    const content = Array.from({ length: 50 }, (_, i) => `line ${i}`).join("\n");
    await gate.check({ tool: "Write", input: { file_path: `${root}/a.ts`, content } });
    expect(approver.seen[0]!.proposed).toBe(content);
  });
  it("does not offer editing when the text holds a secret", async () => {
    const approver = new ScriptedApprover();
    const gate = new Gate({ root, approver });
    await gate.check({ tool: "Write", input: { file_path: `${root}/b.ts`, content: `const k = "sk-ant-api03-${"q".repeat(40)}";` } });
    expect(approver.seen[0]!.proposed).toBeUndefined();
  });
});
