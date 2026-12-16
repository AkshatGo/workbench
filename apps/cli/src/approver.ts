import { createInterface } from "node:readline/promises";
import type { Approver, CardAnswer, StepCard } from "@workbench/core";
import { c, renderCard } from "./ui.ts";

/** Shows each step card in the terminal and waits for a key. */
export class TerminalApprover implements Approver {
  constructor(private opts: { autoAcceptLow?: boolean; onAnswer?: (cardId: string, answer: string) => void } = {}) {}

  async review(card: StepCard): Promise<CardAnswer> {
    process.stdout.write("\n" + renderCard(card) + "\n");
    if (this.opts.autoAcceptLow && card.risk === "low") {
      process.stdout.write(c.mine("  accepted automatically (low risk, --accept-low)\n"));
      return { kind: "accept" };
    }
    if (!process.stdin.isTTY) {
      process.stdout.write(c.warn("  no terminal to ask in; rejected\n"));
      return { kind: "reject", note: "No developer was available to review this step." };
    }
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      for (;;) {
        const a = (await rl.question(`  ${c.bold("[a]")}ccept  ${c.bold("[r]")}eject  ${c.bold("[v]")}iew all  ${c.bold("[q]")}uit  › `)).trim().toLowerCase();
        if (a === "a" || a === "y") {
          if (card.question) {
            // Pair mode: one optional line, kept for the Recap.
            const ans = (await rl.question(`  ${c.agent("?")} ${card.question} ${c.dim("(Enter skips) ›")} `)).trim();
            if (ans) this.opts.onAnswer?.(card.id, ans);
          }
          return { kind: "accept" };
        }
        if (a === "v") {
          process.stdout.write(renderCard(card, { full: true }) + "\n");
          continue;
        }
        if (a === "r" || a === "n") {
          const note = (await rl.question(`  ${c.dim("why? (optional, the agent reads this) ›")} `)).trim();
          return note ? { kind: "reject", note } : { kind: "reject" };
        }
        if (a === "q") {
          process.stdout.write(c.warn("  stopping the session\n"));
          process.exit(130);
        }
      }
    } finally {
      rl.close();
    }
  }
}
