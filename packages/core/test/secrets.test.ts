import { describe, expect, it } from "vitest";
import { findSecrets, isSecretFile, redact, redactDeep, SecretVault } from "../src/secrets.ts";

const ANT = "sk-ant-api03-" + "a".repeat(40);
const GH = "ghp_" + "b".repeat(36);

describe("secrets", () => {
  it("recognises secrets files and allows templates", () => {
    expect(isSecretFile(".env")).toBe(true);
    expect(isSecretFile("apps/web/.env.local")).toBe(true);
    expect(isSecretFile("C:\\proj\\.env")).toBe(true);
    expect(isSecretFile(".env.example")).toBe(false);
    // Names Windows opens as .env: trailing dots and spaces, alternate data streams, any case.
    expect(isSecretFile(".env.")).toBe(true);
    expect(isSecretFile(".env ")).toBe(true);
    expect(isSecretFile(".env::$DATA")).toBe(true);
    expect(isSecretFile("C:\\proj\\.ENV.LOCAL:stream")).toBe(true);
    expect(isSecretFile("keys\\server.pem. ")).toBe(true);
    expect(isSecretFile("C:\\proj\\src\\env.ts")).toBe(false);
    expect(isSecretFile("src/env.ts")).toBe(false);
  });

  it("finds well-known token shapes", () => {
    const rules = findSecrets(`a ${ANT} b ${GH} c AKIAABCDEFGHIJKLMNOP postgres://u:pa55@db.x/y`).map((h) => h.rule);
    expect(rules).toEqual(expect.arrayContaining(["anthropic-key", "github-token", "aws-access-key", "db-url-password"]));
  });

  it("does not flag ordinary code", () => {
    expect(findSecrets("const sk = 'sk-short'; function skip() { return 'ghp'; }")).toEqual([]);
  });

  it("redacts known values even without a recognisable shape", () => {
    const v = new SecretVault();
    v.addEnvFile("DB_PASSWORD='hunter2-very-long'\nexport FOO=bar-baz-qux-1\n# comment\n");
    expect(v.size).toBe(2);
    expect(redact("pw is hunter2-very-long and bar-baz-qux-1", v)).toBe("pw is [REDACTED:known-secret] and [REDACTED:known-secret]");
  });

  it("redacts nested values", () => {
    expect(redactDeep({ a: [ANT], b: { c: `x${GH}` } })).toEqual({ a: ["[REDACTED:anthropic-key]"], b: { c: "x[REDACTED:github-token]" } });
  });
});
