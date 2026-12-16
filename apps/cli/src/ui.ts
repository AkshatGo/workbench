import type { StepCard } from "@workbench/core";

/**
 * Terminal styling. Colour carries meaning, once each, matching the desktop app:
 * vermilion = the agent proposes, teal = you own / accepted, amber = warning,
 * red = failure or blocked. Everything else is ink. NO_COLOR turns it off.
 */
const enabled = !process.env.NO_COLOR && process.stdout.isTTY === true;
const wrap = (code: string) => (s: string) => (enabled ? `\x1b[${code}m${s}\x1b[0m` : s);

export const c = {
  agent: wrap("38;5;202"),
  mine: wrap("38;5;37"),
  warn: wrap("38;5;214"),
  fail: wrap("38;5;160"),
  dim: wrap("2"),
  bold: wrap("1"),
  mono: (s: string) => s,
};

const RISK = { low: c.dim("low risk"), medium: c.warn("medium risk"), high: c.fail("high risk") } as const;

/** Draw a step card as a ruled box. */
export function renderCard(card: StepCard, opts: { full?: boolean; width?: number } = {}): string {
  const width = Math.min(opts.width ?? process.stdout.columns ?? 100, 110);
  const rule = "─".repeat(Math.max(10, width - 2));
  const out: string[] = [];
  out.push(c.agent(`┌${rule}`));
  out.push(`${c.agent("│")} ${c.agent("STEP")} ${c.dim(card.id)}  ${c.bold(card.title)}`);
  out.push(`${c.agent("│")} ${card.what}`);
  out.push(`${c.agent("│")} ${RISK[card.risk]} · ${c.dim(card.reason)}${card.files.length ? c.dim(` · ${card.files.join(", ")}`) : ""}`);
  if (card.preview) {
    const lines = card.preview.split("\n");
    const max = opts.full ? lines.length : 40;
    out.push(c.agent("│"));
    for (const l of lines.slice(0, max)) {
      const styled = l.startsWith("+") && !l.startsWith("+++") ? c.mine(l) : l.startsWith("-") && !l.startsWith("---") ? c.fail(l) : l.startsWith("@@") ? c.dim(l) : l;
      out.push(`${c.agent("│")} ${styled}`);
    }
    if (lines.length > max) out.push(`${c.agent("│")} ${c.dim(`… ${lines.length - max} more lines (press v to see all)`)}`);
  }
  out.push(c.agent(`└${rule}`));
  return out.join("\n");
}
