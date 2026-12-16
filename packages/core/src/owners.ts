import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Code the developer marks as "mine". The agent must ask before touching it,
 * whatever the mode. Stored inside .git (git never tracks it), so marking code
 * never dirties the working tree or slips into an agent's checkpoint.
 *
 * Entries are repo-relative paths; an entry ending in "/" covers a folder.
 */
export class OwnerStore {
  private entries: string[];
  readonly file: string;

  constructor(private root: string) {
    const gitDir = path.join(root, ".git");
    const base = existsSync(gitDir) && statSync(gitDir).isDirectory() ? path.join(gitDir, "workbench") : path.join(root, ".workbench");
    this.file = path.join(base, "owners.json");
    this.entries = this.load();
  }

  private load(): string[] {
    if (!existsSync(this.file)) return [];
    try {
      const data = JSON.parse(readFileSync(this.file, "utf8")) as { mine?: unknown };
      return Array.isArray(data.mine) ? data.mine.filter((x): x is string => typeof x === "string").map(norm) : [];
    } catch {
      return [];
    }
  }

  list(): string[] {
    return [...this.entries];
  }

  isMine(rel: string): boolean {
    const p = norm(rel);
    return this.entries.some((e) => (e.endsWith("/") ? p.startsWith(e) : p === e));
  }

  set(rel: string, mine: boolean): void {
    const p = norm(rel);
    this.entries = this.entries.filter((e) => e !== p);
    if (mine) this.entries.push(p);
    this.entries.sort();
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify({ mine: this.entries }, null, 2) + "\n");
  }
}

const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "");
