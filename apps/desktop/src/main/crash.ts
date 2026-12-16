import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { redact, SecretVault } from "@workbench/core";
import type { CrashReport } from "../shared/api.ts";

const KEEP = 20;
const MAX_STACK = 8000;

/**
 * Opt-in crash reports. Every report is written to disk first, scrubbed: no
 * secrets (token shapes and known env values), no home folder or user name,
 * no project path, no code. The developer can read each one before it goes
 * anywhere. Nothing is sent unless they turned sending on, and only to the
 * endpoint built into this release (none until Workbench's server exists).
 */
export class CrashReports {
  constructor(
    private opts: {
      dir: string;
      version: string;
      endpoint: string | null;
      enabled: () => Promise<boolean>;
      vault?: () => SecretVault | undefined;
      projectRoot?: () => string | null;
      fetch?: (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number }>;
      platform?: string;
      arch?: string;
      home?: string;
      now?: () => Date;
    },
  ) {}

  /** Record an error. Never throws: a crash reporter that crashes helps no one. */
  record(where: CrashReport["where"], err: unknown): CrashReport | null {
    try {
      const e = err instanceof Error ? err : new Error(typeof err === "string" ? err : JSON.stringify(err ?? "unknown"));
      const report: CrashReport = {
        id: randomUUID(),
        at: (this.opts.now?.() ?? new Date()).toISOString(),
        version: this.opts.version,
        platform: this.opts.platform ?? process.platform,
        arch: this.opts.arch ?? process.arch,
        where,
        message: this.scrub(e.message).slice(0, 1000),
        stack: this.scrub(e.stack ?? "").slice(0, MAX_STACK),
        sent: false,
      };
      mkdirSync(this.opts.dir, { recursive: true });
      writeFileSync(path.join(this.opts.dir, `${report.id}.json`), JSON.stringify(report, null, 2));
      this.prune();
      void this.flush();
      return report;
    } catch {
      return null;
    }
  }

  list(): CrashReport[] {
    if (!existsSync(this.opts.dir)) return [];
    return readdirSync(this.opts.dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => {
        try {
          return JSON.parse(readFileSync(path.join(this.opts.dir, f), "utf8")) as CrashReport;
        } catch {
          return null;
        }
      })
      .filter((r): r is CrashReport => !!r)
      .sort((a, b) => b.at.localeCompare(a.at));
  }

  remove(id: string): CrashReport[] {
    if (/^[0-9a-f-]{36}$/.test(id)) rmSync(path.join(this.opts.dir, `${id}.json`), { force: true });
    return this.list();
  }

  clear(): CrashReport[] {
    for (const r of this.list()) this.remove(r.id);
    return [];
  }

  /** Send unsent reports, only when the developer opted in and this build has an endpoint. */
  async flush(): Promise<{ sent: number; reason?: string }> {
    if (!(await this.opts.enabled())) return { sent: 0, reason: "Crash reports are off." };
    if (!this.opts.endpoint) return { sent: 0, reason: "This build has no crash server yet; reports stay on this computer." };
    const doFetch = this.opts.fetch ?? (globalThis.fetch as unknown as NonNullable<typeof this.opts.fetch>);
    let sent = 0;
    for (const r of this.list().filter((x) => !x.sent)) {
      try {
        const { sent: _s, ...body } = r;
        void _s;
        const res = await doFetch(this.opts.endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        if (!res.ok) break;
        writeFileSync(path.join(this.opts.dir, `${r.id}.json`), JSON.stringify({ ...r, sent: true }, null, 2));
        sent++;
      } catch {
        break;
      }
    }
    return { sent };
  }

  private scrub(text: string): string {
    // URLs first (any scheme: https, postgres, redis…): drop credentials and query strings.
    let t = text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1").replace(/\b([a-z][a-z0-9+.-]*:\/\/[^\s?#]+)\?[^\s)]*/gi, "$1?<query>");
    t = redact(t, this.opts.vault?.());
    const root = this.opts.projectRoot?.();
    if (root) t = t.split(root).join("<project>").split(root.replace(/\\/g, "/")).join("<project>");
    const home = this.opts.home ?? os.homedir();
    if (home) t = t.split(home).join("~").split(home.replace(/\\/g, "/")).join("~");
    // User names in paths that are not this home folder (other drives, WSL).
    t = t.replace(/([\\/](?:Users|home)[\\/])[^\\/\s:)]+/gi, "$1<you>");
    return t;
  }

  private prune(): void {
    const all = this.list();
    for (const r of all.slice(KEEP)) rmSync(path.join(this.opts.dir, `${r.id}.json`), { force: true });
  }
}
