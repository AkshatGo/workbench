/** One findings format for every analyzer, JS or Python. */

export type FindingKind =
  | "unused-file"
  | "unused-export"
  | "unused-code"
  | "unused-dependency"
  | "missing-dependency"
  | "duplicate"
  | "ai-leftover"
  | "debug-print"
  | "commented-code"
  | "stub"
  | "unused-env";

export type Confidence = "high" | "medium" | "low";

/** How a finding can be fixed automatically. Every fix is checked before it is applied. */
export type Fix =
  | { type: "delete-file"; path: string }
  /** Remove lines start..end (1-based, inclusive) only if they still read exactly `expect`. */
  | { type: "remove-lines"; path: string; start: number; end: number; expect: string }
  /** Drop the `export` keyword from one line (the code stays, it is just no longer public). */
  | { type: "unexport"; path: string; line: number; expect: string }
  | { type: "remove-dependency"; manifest: string; name: string };

export interface Finding {
  /** Stable across scans: the same issue keeps the same id. */
  id: string;
  kind: FindingKind;
  title: string;
  /** Where it is. */
  file?: string;
  line?: number;
  /** Why Workbench thinks so, in plain words. */
  evidence: string;
  confidence: Confidence;
  /** Why acting on it might be wrong. */
  caution?: string;
  /** Absent when Workbench only explains (duplicates, stubs, missing dependencies). */
  fix?: Fix;
  /** The tool that found it. */
  source: "knip" | "jscpd" | "deptry" | "vulture" | "workbench";
  /** True when Workbench's own agent created the file. */
  agentMade?: boolean;
  /** True when the file is marked "mine": never selected for a fix by default. */
  owned?: boolean;
}

export interface ScanResult {
  root: string;
  findings: Finding[];
  /** Findings worth acting on (high and medium confidence), the number on the Cleanup icon. */
  junkCount: number;
  /** Tools that could not run, and why. */
  skipped: { tool: string; reason: string }[];
  ms: number;
}

export const KIND_LABEL: Record<FindingKind, string> = {
  "unused-file": "Unused file",
  "unused-export": "Unused export",
  "unused-code": "Unused code",
  "unused-dependency": "Unused package",
  "missing-dependency": "Missing package",
  duplicate: "Duplicate code",
  "ai-leftover": "AI leftover",
  "debug-print": "Debug print",
  "commented-code": "Commented-out code",
  stub: "Unfinished stub",
  "unused-env": "Unused env var",
};
