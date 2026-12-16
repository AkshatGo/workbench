import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type { Approver, CardAnswer, StepCard } from "../src/types.ts";

export function tempRepo(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(path.join(tmpdir(), "wb-test-"));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), body);
  }
  const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, stdio: "pipe" });
  g("init", "-q", "-b", "main");
  g("config", "core.autocrlf", "false");
  g("add", "-A");
  g("commit", "-q", "--allow-empty", "-m", "init");
  return dir;
}

/** An approver that answers from a script and records every card it saw. */
export class ScriptedApprover implements Approver {
  seen: StepCard[] = [];
  constructor(private answer: (card: StepCard) => CardAnswer = () => ({ kind: "accept" })) {}
  async review(card: StepCard): Promise<CardAnswer> {
    this.seen.push(card);
    return this.answer(card);
  }
}
