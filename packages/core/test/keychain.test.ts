import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openKeyStore } from "../src/keychain.ts";

describe("key store (file fallback)", () => {
  it("stores, reads and deletes a key in a user-only file", async () => {
    const dir = path.join(mkdtempSync(path.join(tmpdir(), "wb-keys-")), "store");
    const ks = await openKeyStore({ dir, forceFile: true });
    expect(ks.backend).toBe("file");
    expect(await ks.get("anthropic")).toBeNull();
    await ks.set("anthropic", "sk-ant-test");
    expect(await ks.get("anthropic")).toBe("sk-ant-test");
    if (process.platform !== "win32") expect(statSync(path.join(dir, "credentials.json")).mode & 0o777).toBe(0o600);
    await ks.delete("anthropic");
    expect(await ks.get("anthropic")).toBeNull();
  });
});
