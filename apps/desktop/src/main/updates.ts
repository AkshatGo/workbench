import type { UpdateStatus } from "../shared/api.ts";

/**
 * The part of electron-updater Workbench uses, so the logic is testable
 * without Electron. main.ts passes the real autoUpdater.
 */
export interface Updater {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: "checking-for-update" | "update-available" | "update-not-available" | "download-progress" | "update-downloaded" | "error", cb: (arg?: unknown) => void): unknown;
}

export type UpdatePolicy = "ask" | "auto" | "off";

const SIX_HOURS = 6 * 3600_000;

/**
 * Updates stay in the developer's hands. "ask" (the default) checks, then
 * waits for a click to download and another to restart; "auto" downloads in
 * the background and installs when the app quits; "off" never checks. A
 * session in progress is never interrupted: installing waits for it to end.
 */
export class UpdateController {
  private status: UpdateStatus = { state: "idle" };
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private updater: Updater | null,
    private opts: { version: string; policy: () => Promise<UpdatePolicy>; busy: () => boolean; emit: (s: UpdateStatus) => void; now?: () => Date },
  ) {
    if (!updater) {
      this.status = { state: "unavailable", message: "Updates work in the installed app, not in a development build." };
      return;
    }
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.on("checking-for-update", () => this.set({ state: "checking" }));
    updater.on("update-not-available", () => this.set({ state: "current", checkedAt: this.now() }));
    updater.on("update-available", (info) => {
      const v = version(info);
      this.set({ state: "available", version: v, notes: notes(info), checkedAt: this.now() });
      void this.opts.policy().then(async (p) => {
        if (p === "auto") await this.download();
      });
    });
    updater.on("download-progress", (p) => this.set({ state: "downloading", version: this.version(), percent: Math.round(Number((p as { percent?: number })?.percent ?? 0)) }));
    updater.on("update-downloaded", (info) => {
      this.set({ state: "ready", version: version(info) ?? this.version() });
      void this.opts.policy().then((p) => (updater.autoInstallOnAppQuit = p === "auto"));
    });
    updater.on("error", (e) => this.set({ state: "error", message: plainError(e) }));
  }

  get(): UpdateStatus {
    return this.status;
  }

  /** Check now, and every six hours while the app is open (unless updates are off). */
  async start(): Promise<void> {
    if (!this.updater || (await this.opts.policy()) === "off") return;
    await this.check();
    this.timer ??= setInterval(() => void this.check(), SIX_HOURS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async check(): Promise<UpdateStatus> {
    if (!this.updater) return this.status;
    if (this.status.state === "downloading" || this.status.state === "ready") return this.status;
    try {
      await this.updater.checkForUpdates();
    } catch (e) {
      this.set({ state: "error", message: plainError(e) });
    }
    return this.status;
  }

  async download(): Promise<UpdateStatus> {
    if (!this.updater || this.status.state !== "available") return this.status;
    this.set({ state: "downloading", version: this.version(), percent: 0 });
    try {
      await this.updater.downloadUpdate();
    } catch (e) {
      this.set({ state: "error", message: plainError(e) });
    }
    return this.status;
  }

  /** Restart into the new version. Refused while a session or a cloud step runs. */
  install(): UpdateStatus {
    if (!this.updater || this.status.state !== "ready") return this.status;
    if (this.opts.busy()) throw new Error("Finish or stop the running step first; restarting would cut it off.");
    this.updater.quitAndInstall(false, true);
    return this.status;
  }

  private version(): string | undefined {
    return "version" in this.status ? this.status.version : undefined;
  }

  private now(): string {
    return (this.opts.now?.() ?? new Date()).toISOString();
  }

  private set(s: UpdateStatus): void {
    this.status = s;
    this.opts.emit(s);
  }
}

const version = (info: unknown): string | undefined => {
  const v = (info as { version?: unknown })?.version;
  return typeof v === "string" ? v.slice(0, 40) : undefined;
};

/** Release notes as plain text, short. */
const notes = (info: unknown): string | undefined => {
  const n = (info as { releaseNotes?: unknown })?.releaseNotes;
  const text = typeof n === "string" ? n : Array.isArray(n) ? n.map((x) => (x as { note?: string })?.note ?? "").join("\n") : "";
  const plain = text.replace(/<[^>]+>/g, "").replace(/\n{3,}/g, "\n\n").trim();
  return plain ? plain.slice(0, 2000) : undefined;
};

function plainError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e ?? "");
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|net::|getaddrinfo/i.test(m)) return "Could not reach the update server. Workbench will try again later.";
  if (/404|Cannot find latest|No published versions/i.test(m)) return "No published release found yet.";
  if (/signature|code sign|not signed/i.test(m)) return "The download failed its signature check, so it was not installed.";
  return "The update check failed. Workbench will try again later.";
}
