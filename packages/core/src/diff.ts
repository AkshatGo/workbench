/**
 * A small line diff for step-card previews. Myers-style LCS on lines, capped
 * so a huge file never stalls the UI; past the cap it falls back to
 * "all removed, all added", which is still correct, only less tidy.
 */

const MAX_CELLS = 4_000_000;

export function lineDiff(before: string, after: string, label = "file", context = 3): string {
  const a = splitLines(before);
  const b = splitLines(after);
  const ops = diffOps(a, b);
  const lines: string[] = [`--- a/${label}`, `+++ b/${label}`];

  // Group into hunks with `context` lines around each change.
  let i = 0;
  while (i < ops.length) {
    while (i < ops.length && ops[i]!.kind === " ") i++;
    if (i >= ops.length) break;
    let start = Math.max(0, i - context);
    let end = i;
    let lastChange = i;
    while (end < ops.length && end - lastChange <= context * 2) {
      if (ops[end]!.kind !== " ") lastChange = end;
      end++;
    }
    end = Math.min(ops.length, lastChange + context + 1);
    const hunk = ops.slice(start, end);
    const aStart = hunk[0]!.ai + 1;
    const bStart = hunk[0]!.bi + 1;
    const aLen = hunk.filter((o) => o.kind !== "+").length;
    const bLen = hunk.filter((o) => o.kind !== "-").length;
    lines.push(`@@ -${aStart},${aLen} +${bStart},${bLen} @@`);
    for (const o of hunk) lines.push(o.kind + o.text);
    i = end;
  }
  return lines.join("\n");
}

interface Op {
  kind: " " | "-" | "+";
  text: string;
  ai: number;
  bi: number;
}

function diffOps(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;
  if (n * m > MAX_CELLS) {
    return [
      ...a.map((text, k) => ({ kind: "-" as const, text, ai: k, bi: 0 })),
      ...b.map((text, k) => ({ kind: "+" as const, text, ai: n, bi: k })),
    ];
  }
  // LCS table, computed backwards.
  const w = m + 1;
  const t = new Uint32Array((n + 1) * w);
  for (let x = n - 1; x >= 0; x--) {
    for (let y = m - 1; y >= 0; y--) {
      t[x * w + y] = a[x] === b[y] ? t[(x + 1) * w + y + 1]! + 1 : Math.max(t[(x + 1) * w + y]!, t[x * w + y + 1]!);
    }
  }
  const ops: Op[] = [];
  let x = 0;
  let y = 0;
  while (x < n && y < m) {
    if (a[x] === b[y]) {
      ops.push({ kind: " ", text: a[x]!, ai: x, bi: y });
      x++;
      y++;
    } else if (t[(x + 1) * w + y]! >= t[x * w + y + 1]!) {
      ops.push({ kind: "-", text: a[x]!, ai: x, bi: y });
      x++;
    } else {
      ops.push({ kind: "+", text: b[y]!, ai: x, bi: y });
      y++;
    }
  }
  while (x < n) ops.push({ kind: "-", text: a[x]!, ai: x++, bi: y });
  while (y < m) ops.push({ kind: "+", text: b[y]!, ai: x, bi: y++ });
  return ops;
}

function splitLines(s: string): string[] {
  if (s === "") return [];
  const parts = s.split("\n");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}
