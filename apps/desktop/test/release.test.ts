import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SecretVault } from "@workbench/core";
import { describe, expect, it, vi } from "vitest";
import type { UpdateStatus } from "../src/shared/api.ts";
import { CrashReports } from "../src/main/crash.ts";
import { UpdateController, type Updater, type UpdatePolicy } from "../src/main/updates.ts";

type Handler = (arg?: unknown) => void;
function fakeUpdater() {
  const on = new Map<string, Handler>();
  const u = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    checks: 0,
    downloads: 0,
    installs: 0,
    next: "none" as "none" | "available" | "fail",
    async checkForUpdates() {
      u.checks++;
      if (u.next === "fail") throw new Error("getaddrinfo ENOTFOUND github.com");
      fire("checking-for-update");
      if (u.next === "available") fire("update-available", { version: "0.5.1", releaseNotes: "<p>Faster map.</p>" });
      else fire("update-not-available");
    },
    async downloadUpdate() {
      u.downloads++;
      fire("download-progress", { percent: 42.4 });
      fire("update-downloaded", { version: "0.5.1" });
    },
    quitAndInstall() {
      u.installs++;
    },
    on(event: string, cb: Handler) {
      on.set(event, cb);
      return u;
    },
  };
  const fire = (e: string, arg?: unknown) => on.get(e)?.(arg);
  return u;
}

function controller(policy: UpdatePolicy, opts: { busy?: boolean } = {}) {
  const u = fakeUpdater();
  const seen: UpdateStatus[] = [];
  const c = new UpdateController(u as unknown as Updater, {
    version: "0.5.0",
    policy: async () => policy,
    busy: () => opts.busy ?? false,
    emit: (s) => seen.push(s),
    now: () => new Date("2026-12-16T12:00:00Z"),
  });
  return { u, c, seen };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("updates", () => {
  it("never downloads or installs on its own in ask mode", async () => {
    const { u, c, seen } = controller("ask");
    expect(u.autoDownload).toBe(false);
    expect(u.autoInstallOnAppQuit).toBe(false);
    u.next = "available";
    await c.check();
    await tick();
    expect(c.get()).toMatchObject({ state: "available", version: "0.5.1", notes: "Faster map." });
    expect(u.downloads).toBe(0);
    await c.download();
    expect(seen.some((s) => s.state === "downloading" && s.percent === 42)).toBe(true);
    expect(c.get()).toEqual({ state: "ready", version: "0.5.1" });
    await tick();
    expect(u.autoInstallOnAppQuit).toBe(false);
    expect(u.installs).toBe(0);
    c.install();
    expect(u.installs).toBe(1);
  });

  it("downloads in the background and installs on quit in auto mode", async () => {
    const { u, c } = controller("auto");
    u.next = "available";
    await c.check();
    await tick();
    await tick();
    expect(u.downloads).toBe(1);
    expect(c.get().state).toBe("ready");
    expect(u.autoInstallOnAppQuit).toBe(true);
  });

  it("does not check at all when off", async () => {
    const { u, c } = controller("off");
    await c.start();
    expect(u.checks).toBe(0);
    c.stop();
  });

  it("refuses to restart while a step is running", async () => {
    const { u, c } = controller("ask", { busy: true });
    u.next = "available";
    await c.check();
    await c.download();
    expect(() => c.install()).toThrow(/Finish or stop the running step/);
    expect(u.installs).toBe(0);
  });

  it("explains failures in plain words", async () => {
    const { u, c } = controller("ask");
    u.next = "fail";
    await c.check();
    expect(c.get()).toEqual({ state: "error", message: "Could not reach the update server. Workbench will try again later." });
  });

  it("says so in a development build", async () => {
    const c = new UpdateController(null, { version: "0.0.1", policy: async () => "ask", busy: () => false, emit: () => {} });
    expect(c.get().state).toBe("unavailable");
    expect((await c.check()).state).toBe("unavailable");
  });
});

describe("crash reports", () => {
  type Send = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number }>;
  const setup = (o: { enabled?: boolean; endpoint?: string | null } = {}) => {
    const dir = mkdtempSync(path.join(tmpdir(), "wb-crash-"));
    const vault = new SecretVault();
    vault.add("hunter2-database-password");
    const fetch = vi.fn<Send>(async () => ({ ok: true, status: 200 }));
    const crashes = new CrashReports({
      dir,
      version: "0.5.0",
      endpoint: o.endpoint === undefined ? "https://crash.example.test/v1" : o.endpoint,
      enabled: async () => o.enabled ?? false,
      vault: () => vault,
      projectRoot: () => "/home/devname/code/my-app",
      home: "/home/devname",
      fetch,
      platform: "linux",
      arch: "x64",
    });
    return { dir, crashes, fetch };
  };

  it("scrubs secrets, the project path, the home folder, other user names and URL credentials", () => {
    const { crashes, dir } = setup();
    const err = new Error("connect failed: postgres://admin:hunter2-database-password@db.internal/app?sslmode=require key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789");
    err.stack = `${err.message}\n    at load (/home/devname/code/my-app/src/db.ts:4:2)\n    at run (/home/devname/.npm/x.js:1:1)\n    at other (/Users/someone/lib.js:2:2)\n    at api (https://user:pw@api.example.com/v1/run?token=abc)`;
    const r = crashes.record("main", err)!;
    const text = readFileSync(path.join(dir, `${r.id}.json`), "utf8");
    for (const leak of ["hunter2-database-password", "sk-ant-api03", "devname", "someone", "user:pw", "token=abc", "sslmode"]) expect(text).not.toContain(leak);
    expect(r.stack).toContain("<project>/src/db.ts");
    expect(r.stack).toContain("~/.npm/x.js");
    expect(r.stack).toContain("/Users/<you>/lib.js");
    expect(r).toMatchObject({ version: "0.5.0", platform: "linux", where: "main", sent: false });
  });

  it("keeps reports on this computer until the developer turns sending on", async () => {
    const { crashes, fetch } = setup({ enabled: false });
    crashes.record("renderer", new Error("boom"));
    await tick();
    expect(fetch).not.toHaveBeenCalled();
    expect(await crashes.flush()).toEqual({ sent: 0, reason: "Crash reports are off." });
    expect(crashes.list()[0]!.sent).toBe(false);
  });

  it("does not send when this build has no crash server", async () => {
    const { crashes, fetch } = setup({ enabled: true, endpoint: null });
    crashes.record("main", new Error("boom"));
    expect((await crashes.flush()).reason).toMatch(/no crash server/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends the scrubbed report once when opted in, and marks it sent", async () => {
    const { crashes, fetch } = setup({ enabled: true });
    crashes.record("main", new Error("boom at /home/devname/code/my-app/x.ts"));
    await tick();
    await tick();
    expect(fetch).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetch.mock.calls[0]![1].body);
    expect(body.message).toBe("boom at <project>/x.ts");
    expect(body).not.toHaveProperty("sent");
    expect(crashes.list()[0]!.sent).toBe(true);
    expect((await crashes.flush()).sent).toBe(0);
  });

  it("keeps the newest 20 and deletes only real report ids", () => {
    const { crashes, dir } = setup();
    for (let i = 0; i < 25; i++) crashes.record("main", new Error(`e${i}`));
    expect(crashes.list()).toHaveLength(20);
    crashes.remove("../../etc/passwd");
    expect(readdirSync(dir)).toHaveLength(20);
    crashes.remove(crashes.list()[0]!.id);
    expect(crashes.list()).toHaveLength(19);
    expect(crashes.clear()).toEqual([]);
  });
});
