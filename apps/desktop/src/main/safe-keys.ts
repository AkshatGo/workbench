import { existsSync, mkdirSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { safeStorage } from "electron";
import type { KeyStore } from "@workbench/core";

/**
 * Keys encrypted with the OS keychain through Electron safeStorage
 * (Keychain on macOS, DPAPI on Windows, libsecret/kwallet on Linux).
 * The encrypted blob lives in the app's data folder; the UI never sees a value.
 * Call after the app is ready.
 */
export async function safeStorageKeys(dataDir: string): Promise<KeyStore> {
  const file = path.join(dataDir, "keys.bin");
  const available = await safeStorage.isAsyncEncryptionAvailable();

  const write = async (d: Record<string, string>) => {
    mkdirSync(dataDir, { recursive: true });
    if (Object.keys(d).length === 0) return rmSync(file, { force: true });
    await writeFile(file, await safeStorage.encryptStringAsync(JSON.stringify(d)), { mode: 0o600 });
  };
  const read = async (): Promise<Record<string, string>> => {
    if (!existsSync(file)) return {};
    try {
      const r = await safeStorage.decryptStringAsync(await readFile(file));
      const data = JSON.parse(r.result) as Record<string, string>;
      if (r.shouldReEncrypt) await write(data); // the OS rotated its key
      return data;
    } catch {
      return {};
    }
  };

  return {
    backend: available ? "os-keychain" : "file",
    async get(account) {
      return (await read())[account] ?? null;
    },
    async set(account, value) {
      if (!available) throw new Error("This system has no keychain Workbench can use. On Linux, install gnome-keyring or KWallet.");
      await write({ ...(await read()), [account]: value });
    },
    async delete(account) {
      const d = await read();
      delete d[account];
      await write(d);
    },
  };
}
