import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * What the developer has shown they understand in this repo. A concept answered
 * correctly twice is not asked again; a skipped question counts against nothing.
 * Kept inside .git, so it never shows up in the developer's tree.
 */
export interface ConceptRecord {
  asked: number;
  correct: number;
  skipped: number;
  last: string;
}

export const MASTERED_AFTER = 2;

export function workbenchDir(root: string): string {
  const gitDir = path.join(root, ".git");
  return existsSync(gitDir) && statSync(gitDir).isDirectory() ? path.join(gitDir, "workbench") : path.join(root, ".workbench");
}

export class Ledger {
  readonly file: string;
  constructor(root: string) {
    this.file = path.join(workbenchDir(root), "ledger.json");
  }
  all(): Record<string, ConceptRecord> {
    try {
      const d = JSON.parse(readFileSync(this.file, "utf8")) as { concepts?: Record<string, ConceptRecord> };
      return d.concepts && typeof d.concepts === "object" ? d.concepts : {};
    } catch {
      return {};
    }
  }
  mastered(concept: string): boolean {
    return (this.all()[norm(concept)]?.correct ?? 0) >= MASTERED_AFTER;
  }
  masteredList(): string[] {
    return Object.entries(this.all())
      .filter(([, r]) => r.correct >= MASTERED_AFTER)
      .map(([k]) => k)
      .sort();
  }
  record(concept: string, outcome: "correct" | "wrong" | "skipped"): ConceptRecord {
    const all = this.all();
    const k = norm(concept);
    const r = all[k] ?? { asked: 0, correct: 0, skipped: 0, last: "" };
    if (outcome === "skipped") r.skipped++;
    else r.asked++;
    if (outcome === "correct") r.correct++;
    r.last = new Date().toISOString();
    all[k] = r;
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify({ concepts: all }, null, 2) + "\n");
    return r;
  }
}

const norm = (c: string) => c.trim().toLowerCase().replace(/\s+/g, " ");
