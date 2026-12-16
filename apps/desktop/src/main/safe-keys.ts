import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { safeStorage } from "electron";
import type { KeyStore } from "@workbench/core";

/**
 * Keys encrypted with the OS keychain through Electron safeStorage
 * (Keychain on macOS, DPAPI on Windows, libsecret/kwallet on Linux).
 * The encrypted blob lives in the app's data folder; the UI never sees a value.
 */
export function safeStorageKeys(dataDir: string): KeyStore {
  const file = path.join(dataDir, "keys.bin");
  const read = (): Record<string, string> => {
    if (!existsSync(file)) return {};
    try {
      return JSON.parse(safeStorage.decryptString(readFileSync(file)));
    } catch {
      return {};
    }
  };
  const write = (d: Record<string, string>) => {
    mkdirSync(dataDir, { recursive: true });
    if (Object.keys(d).length === 0) return rmSync(file, { force: true });
    writeFileSync(file, safeStorage.encryptString(JSON.stringify(d)), { mode: 0o600 });
  };
  const available = safeStorage.isEncryptionAvailable();
  return {
    backend: available ? "os-keychain" : "file",
    async get(account) {
      return read()[account] ?? null;
    },
    async set(account, value) {
      if (!available) throw new Error("This system has no keychain Workbench can use. On Linux, install gnome-keyring or kwallet.");
      write({ ...read(), [account]: value });
    },
    async delete(account) {
      const d = read();
      delete d[account];
      write(d);
    },
  };
}
