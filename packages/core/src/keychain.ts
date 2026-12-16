import { execFile, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import path from "node:path";

/**
 * Where Workbench keeps the developer's keys.
 * - macOS: the login Keychain (security).
 * - Linux: the Secret Service (secret-tool), which GNOME Keyring and KWallet provide.
 * - Otherwise, or when those are missing: a file readable only by the user,
 *   and `backend` says so. The desktop app replaces this with Electron safeStorage.
 * Values never touch argv on Linux (stdin) and are never logged.
 */

const SERVICE = "workbench";

export interface KeyStore {
  backend: "macos-keychain" | "secret-service" | "os-keychain" | "file";
  get(account: string): Promise<string | null>;
  set(account: string, value: string): Promise<void>;
  delete(account: string): Promise<void>;
}

export async function openKeyStore(opts: { dir?: string; forceFile?: boolean } = {}): Promise<KeyStore> {
  if (!opts.forceFile) {
    if (platform() === "darwin" && (await has("security"))) return macStore();
    if (platform() === "linux" && (await has("secret-tool")) && process.env.DBUS_SESSION_BUS_ADDRESS) return secretServiceStore();
  }
  return fileStore(opts.dir ?? path.join(homedir(), ".workbench"));
}

function has(bin: string): Promise<boolean> {
  return new Promise((resolve) => execFile(process.platform === "win32" ? "where" : "which", [bin], (e) => resolve(!e)));
}

function run(bin: string, args: string[], stdin?: string): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    child.stdout.on("data", (b: Buffer) => (out += b.toString("utf8")));
    child.on("error", () => resolve({ code: 127, out: "" }));
    child.on("close", (code) => resolve({ code: code ?? 1, out }));
    if (stdin !== undefined) child.stdin.end(stdin);
    else child.stdin.end();
  });
}

function macStore(): KeyStore {
  return {
    backend: "macos-keychain",
    async get(account) {
      const r = await run("security", ["find-generic-password", "-s", SERVICE, "-a", account, "-w"]);
      return r.code === 0 ? r.out.replace(/\n$/, "") : null;
    },
    async set(account, value) {
      // -w with no value would prompt; the value is passed as an argument, visible only to this user's processes briefly.
      const r = await run("security", ["add-generic-password", "-U", "-s", SERVICE, "-a", account, "-w", value]);
      if (r.code !== 0) throw new Error("Could not save to the macOS Keychain.");
    },
    async delete(account) {
      await run("security", ["delete-generic-password", "-s", SERVICE, "-a", account]);
    },
  };
}

function secretServiceStore(): KeyStore {
  return {
    backend: "secret-service",
    async get(account) {
      const r = await run("secret-tool", ["lookup", "service", SERVICE, "account", account]);
      return r.code === 0 && r.out ? r.out.replace(/\n$/, "") : null;
    },
    async set(account, value) {
      const r = await run("secret-tool", ["store", `--label=Workbench ${account}`, "service", SERVICE, "account", account], value);
      if (r.code !== 0) throw new Error("Could not save to the Secret Service keyring.");
    },
    async delete(account) {
      await run("secret-tool", ["clear", "service", SERVICE, "account", account]);
    },
  };
}

function fileStore(dir: string): KeyStore {
  const file = path.join(dir, "credentials.json");
  const read = (): Record<string, string> => {
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return {};
    }
  };
  const write = (data: Record<string, string>) => {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
    try {
      chmodSync(file, 0o600);
    } catch {
      /* Windows */
    }
  };
  return {
    backend: "file",
    async get(account) {
      return read()[account] ?? null;
    },
    async set(account, value) {
      write({ ...read(), [account]: value });
    },
    async delete(account) {
      const d = read();
      delete d[account];
      if (Object.keys(d).length) write(d);
      else rmSync(file, { force: true });
    },
  };
}
