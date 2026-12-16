import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Findings the developer rejected. Stored inside .git like the owners file, so
 * it never dirties the tree. A rejected finding keeps its id across scans and
 * is not raised again.
 */
export class IgnoreStore {
  readonly file: string;
  private data: Record<string, { title: string; at: string }>;

  constructor(root: string) {
    const gitDir = path.join(root, ".git");
    const base = existsSync(gitDir) && statSync(gitDir).isDirectory() ? path.join(gitDir, "workbench") : path.join(root, ".workbench");
    this.file = path.join(base, "cleanup-ignore.json");
    this.data = this.load();
  }

  private load(): Record<string, { title: string; at: string }> {
    try {
      const raw = JSON.parse(readFileSync(this.file, "utf8")) as { ignored?: unknown };
      const out: Record<string, { title: string; at: string }> = {};
      if (raw.ignored && typeof raw.ignored === "object") {
        for (const [id, v] of Object.entries(raw.ignored as Record<string, unknown>)) {
          if (/^[a-f0-9]{6,40}$/.test(id) && v && typeof v === "object") out[id] = { title: String((v as { title?: unknown }).title ?? ""), at: String((v as { at?: unknown }).at ?? "") };
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  has(id: string): boolean {
    return id in this.data;
  }

  list(): { id: string; title: string; at: string }[] {
    return Object.entries(this.data).map(([id, v]) => ({ id, ...v }));
  }

  add(id: string, title: string): void {
    this.data[id] = { title, at: new Date().toISOString() };
    this.save();
  }

  remove(id: string): void {
    delete this.data[id];
    this.save();
  }

  private save(): void {
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify({ ignored: this.data }, null, 2) + "\n");
  }
}
