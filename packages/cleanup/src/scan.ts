import { createHash } from "node:crypto";
import { OwnerStore } from "@workbench/core";
import { collectFacts } from "@workbench/map";
import { jscpd, knip } from "./analyzers/js.ts";
import { agentCreatedFiles, leftovers } from "./analyzers/leftovers.ts";
import { deptry, vulture } from "./analyzers/python.ts";
import { IgnoreStore } from "./ignore.ts";
import type { Finding, ScanResult } from "./types.ts";

type Draft = Omit<Finding, "id">;

export interface ScanOptions {
  /** Turn single tools off (tests, or a developer who does not want one). */
  tools?: Partial<Record<"knip" | "jscpd" | "deptry" | "vulture", boolean>>;
  /** Include findings the developer rejected before. */
  includeIgnored?: boolean;
}

const FILE_KINDS = new Set(["unused-file", "ai-leftover"]);
const RANK: Record<Finding["kind"], number> = {
  "ai-leftover": 0,
  "unused-file": 1,
  "unused-dependency": 2,
  "missing-dependency": 3,
  "debug-print": 4,
  "commented-code": 5,
  stub: 6,
  "unused-code": 7,
  "unused-export": 8,
  duplicate: 9,
  "unused-env": 10,
};
const CONF: Record<Finding["confidence"], number> = { high: 0, medium: 1, low: 2 };

/** Scan a project for junk with every analyzer that applies, in one findings format. */
export async function scan(root: string, opts: ScanOptions = {}): Promise<ScanResult> {
  const t0 = Date.now();
  const on = (t: keyof NonNullable<ScanOptions["tools"]>) => opts.tools?.[t] !== false;
  const pf = await collectFacts(root);
  const pyFiles = pf.files.filter((f) => f.endsWith(".py"));
  const agentMade = await agentCreatedFiles(pf.root);

  const skipped: ScanResult["skipped"] = [];
  const jobs: [string, Promise<{ findings: Draft[]; skipped?: string }>][] = [];
  if (on("knip")) jobs.push(["knip", knip(pf.root)]);
  if (on("jscpd")) jobs.push(["jscpd", jscpd(pf.root, pf.files)]);
  if (on("deptry")) jobs.push(["deptry", deptry(pf.root)]);
  if (on("vulture")) jobs.push(["vulture", vulture(pf.root, pyFiles)]);

  const drafts: Draft[] = leftovers(pf, agentMade);
  for (const [tool, job] of jobs) {
    try {
      const r = await job;
      drafts.push(...r.findings);
      if (r.skipped) skipped.push({ tool, reason: r.skipped });
    } catch (e) {
      skipped.push({ tool, reason: (e as Error).message.split("\n")[0] ?? "failed" });
    }
  }

  const owners = new OwnerStore(pf.root);
  const ignore = new IgnoreStore(pf.root);
  let findings: Finding[] = withIds(dedupe(drafts, agentMade).map((d) => ({ ...d, owned: d.file ? owners.isMine(d.file) : false })));
  if (!opts.includeIgnored) findings = findings.filter((f) => !ignore.has(f.id));
  findings.sort((a, b) => RANK[a.kind] - RANK[b.kind] || CONF[a.confidence] - CONF[b.confidence] || (a.file ?? "").localeCompare(b.file ?? "") || (a.line ?? 0) - (b.line ?? 0));

  return { root: pf.root, findings, junkCount: junkCount(findings), skipped, ms: Date.now() - t0 };
}

export const junkCount = (findings: Finding[]) => findings.filter((f) => f.confidence !== "low").length;

/**
 * One finding per problem: a file that will be deleted is one finding, not one
 * per tool plus one per line inside it.
 */
export function dedupe(drafts: Draft[], agentMade: Set<string> = new Set()): Draft[] {
  // The best whole-file finding for each file: ai-leftover beats a plain unused-file.
  const fileLevel = new Map<string, Draft>();
  for (const d of drafts) {
    if (!FILE_KINDS.has(d.kind) || !d.file) continue;
    const prev = fileLevel.get(d.file);
    if (!prev || RANK[d.kind] < RANK[prev.kind] || (d.kind === prev.kind && CONF[d.confidence] < CONF[prev.confidence])) fileLevel.set(d.file, d);
  }
  // knip says a JS file is unused and the agent made it: say so.
  for (const [file, d] of fileLevel) {
    if (d.kind === "unused-file" && agentMade.has(file)) {
      fileLevel.set(file, { ...d, kind: "ai-leftover", title: `${file} was created by the agent and nothing uses it`, evidence: `${d.evidence} A Workbench step added it, so it is likely an abandoned attempt.`, agentMade: true });
    }
  }
  const doomed = new Set([...fileLevel].filter(([, d]) => d.confidence !== "low").map(([f]) => f));

  const out: Draft[] = [...fileLevel.values()];
  const seen = new Set<string>();
  for (const d of drafts) {
    if (FILE_KINDS.has(d.kind)) continue;
    if (d.kind === "duplicate") {
      // A copy inside a file that is going away anyway: mention it on that file instead.
      const pair = /^(.+?):\d+-\d+ and (.+?):\d+-\d+/.exec(d.evidence);
      const [a, b] = pair ? [pair[1]!, pair[2]!] : [d.file ?? "", d.file ?? ""];
      const gone = doomed.has(a) ? a : doomed.has(b) ? b : undefined;
      if (gone) {
        const other = gone === a ? b : a;
        const f = fileLevel.get(gone)!;
        if (!f.evidence.includes("copy of")) f.evidence += ` It is also a copy of code in ${other}.`;
        continue;
      }
    } else if (d.file && doomed.has(d.file) && d.kind !== "unused-dependency" && d.kind !== "missing-dependency") {
      continue; // line-level issue in a file that will be deleted
    }
    const key = `${d.kind}|${d.file}|${d.line}|${d.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out;
}

/** Ids that survive edits elsewhere in the file: based on what the finding is, not where. */
function withIds(drafts: (Draft & { owned?: boolean })[]): Finding[] {
  const counts = new Map<string, number>();
  return drafts.map((d) => {
    const what = d.fix && "expect" in d.fix ? d.fix.expect.trim() : d.fix?.type === "remove-dependency" ? d.fix.name : d.title.replace(/:\d+\b/g, "").replace(/^\d+ lines/, "");
    const key = `${d.kind}|${d.file ?? ""}|${what}`;
    const n = counts.get(key) ?? 0;
    counts.set(key, n + 1);
    const id = createHash("sha1").update(`${key}|${n}`).digest("hex").slice(0, 12);
    const f: Finding = { id, ...d };
    if (!f.owned) delete f.owned;
    return f;
  });
}
