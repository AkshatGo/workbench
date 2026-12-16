import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";

/**
 * Licences are small signed tokens: the server signs with an Ed25519 private
 * key, the app checks them offline with the public key built into it. A
 * licence says only who it is for and which plan; nothing about the code.
 *
 * Format: base64url(JSON payload) + "." + base64url(signature over the first part).
 */
export type Plan = "free" | "pro";

export interface Licence {
  v: 1;
  /** Account id (not the email). */
  sub: string;
  /** GitHub login, shown in Settings. */
  login: string;
  plan: Plan;
  /** Issued at and expiry, seconds since the epoch. Licences are short-lived and refreshed while online. */
  iat: number;
  exp: number;
  /** End of the paid period, when there is one. */
  periodEnd?: number;
}

/** How long a licence keeps working with no connection. */
export const LICENCE_TTL_SECONDS = 14 * 24 * 3600;

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export function signLicence(payload: Omit<Licence, "v">, privateKeyPem: string): string {
  const body = b64(JSON.stringify({ v: 1, ...payload }));
  const sig = sign(null, Buffer.from(body), createPrivateKey(privateKeyPem));
  return `${body}.${b64(sig)}`;
}

export type LicenceCheck = { ok: true; licence: Licence } | { ok: false; reason: "malformed" | "signature" | "expired" };

/** Verify a licence offline. A bad signature never yields a licence, whatever the payload says. */
export function verifyLicence(token: string, publicKeyPem: string | KeyObject, now = Date.now()): LicenceCheck {
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: "malformed" };
  let good = false;
  try {
    const key = typeof publicKeyPem === "string" ? createPublicKey(publicKeyPem) : publicKeyPem;
    good = verify(null, Buffer.from(parts[0]), key, Buffer.from(parts[1], "base64url"));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (!good) return { ok: false, reason: "signature" };
  let p: Licence;
  try {
    p = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as Licence;
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (p.v !== 1 || typeof p.sub !== "string" || (p.plan !== "free" && p.plan !== "pro") || typeof p.exp !== "number") return { ok: false, reason: "malformed" };
  if (p.exp * 1000 <= now) return { ok: false, reason: "expired" };
  return { ok: true, licence: p };
}

/** For setup and tests: a fresh Ed25519 key pair as PEM. */
export function generateLicenceKeys(): { privateKey: string; publicKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
}
