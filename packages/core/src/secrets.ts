/**
 * Secrets: which files hold them, how to spot them in text, and how to strip
 * them before anything reaches a model or a log.
 *
 * The rule the product promises: no secret value ever appears in a model request.
 */

const SECRET_FILE_PATTERNS: RegExp[] = [
  /(^|\/)\.env(\..+)?$/i, // .env, .env.local, .env.production
  /(^|\/)\.envrc$/i,
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /(^|\/)\.npmrc$/i,
  /(^|\/)\.pypirc$/i,
  /(^|\/)\.netrc$/i,
  /(^|\/)\.git-credentials$/i,
  /(^|\/)credentials(\.json)?$/i,
  /(^|\/)service[-_]account.*\.json$/i,
  /(^|\/)\.aws\/(credentials|config)$/i,
  /(^|\/)\.docker\/config\.json$/i,
  /(^|\/)secrets?\.(json|ya?ml|toml)$/i,
];

/** Files that are safe templates even though their names look like env files. */
const SECRET_FILE_ALLOW: RegExp[] = [/(^|\/)\.env\.(example|sample|template)$/i];

export function isSecretFile(relOrAbsPath: string): boolean {
  const p = windowsCanonical(relOrAbsPath);
  if (SECRET_FILE_ALLOW.some((r) => r.test(p))) return false;
  return SECRET_FILE_PATTERNS.some((r) => r.test(p));
}

/**
 * Windows opens `.env.`, `.env ` and `.env::$DATA` as `.env`: it drops trailing
 * dots and spaces from each name and treats `:` as a stream marker. Normalise
 * those away (on every OS: failing closed costs nothing) before matching.
 */
function windowsCanonical(p: string): string {
  return p
    .replace(/\\/g, "/")
    .split("/")
    .map((seg, i) => {
      if (/^\.+$/.test(seg)) return seg;
      const noStream = i === 0 && /^[A-Za-z]:$/.test(seg) ? seg : seg.replace(/:.*$/, "");
      return noStream.replace(/[. ]+$/, "");
    })
    .join("/");
}

interface TokenRule {
  name: string;
  re: RegExp;
}

/** Well-known token shapes. Kept specific to avoid false alarms on ordinary code. */
const TOKEN_RULES: TokenRule[] = [
  { name: "anthropic-key", re: /sk-ant-[A-Za-z0-9_-]{20,}/g },
  { name: "workbench-session", re: /\bwbs_[A-Za-z0-9_-]{43}\b/g },
  { name: "openai-key", re: /sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/g },
  { name: "github-token", re: /(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/g },
  { name: "github-pat", re: /github_pat_[A-Za-z0-9_]{50,}\b/g },
  { name: "aws-access-key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: "stripe-key", re: /(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{20,}\b/g },
  { name: "razorpay-key", re: /rzp_(?:live|test)_[A-Za-z0-9]{14,}\b/g },
  { name: "slack-token", re: /xox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  { name: "google-api-key", re: /AIza[0-9A-Za-z_-]{35}\b/g },
  { name: "private-key-block", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { name: "jwt", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { name: "db-url-password", re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^:\s/@]+:[^@\s]+@/g },
];

export interface SecretHit {
  rule: string;
  index: number;
  length: number;
}

/**
 * Remembers secret values Workbench itself holds (API keys from the keychain,
 * values it wrote to providers) so they are caught even when they have no
 * recognisable shape.
 */
export class SecretVault {
  private values = new Set<string>();

  add(value: string | undefined | null): void {
    if (value && value.length >= 8) this.values.add(value);
  }

  /** Add every value from an env-style file body. */
  addEnvFile(body: string): void {
    for (const line of body.split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*(.*)\s*$/.exec(line);
      if (!m || m[1] === undefined) continue;
      this.add(m[1].replace(/^['"]|['"]$/g, ""));
    }
  }

  /**
   * Remember secrets that text reveals by its structure, so a later bare
   * mention is caught too: the password in a connection URL is a secret
   * wherever else it appears.
   */
  learnFrom(text: string): void {
    for (const m of text.matchAll(/\b[a-z][a-z0-9+.-]*:\/\/[^:\s/@]+:([^@\s]+)@/gi)) this.add(m[1]);
  }

  /** A copy that can learn more without changing this one. */
  clone(): SecretVault {
    const v = new SecretVault();
    for (const x of this.values) v.add(x);
    return v;
  }

  get size(): number {
    return this.values.size;
  }

  known(): Iterable<string> {
    return this.values;
  }
}

export function findSecrets(text: string, vault?: SecretVault): SecretHit[] {
  const hits: SecretHit[] = [];
  for (const rule of TOKEN_RULES) {
    rule.re.lastIndex = 0;
    for (const m of text.matchAll(rule.re)) {
      hits.push({ rule: rule.name, index: m.index ?? 0, length: m[0].length });
    }
  }
  if (vault) {
    for (const v of vault.known()) {
      let from = 0;
      for (;;) {
        const i = text.indexOf(v, from);
        if (i < 0) break;
        hits.push({ rule: "known-secret", index: i, length: v.length });
        from = i + v.length;
      }
    }
  }
  return hits.sort((a, b) => a.index - b.index);
}

/** Replace every secret in `text` with a labelled placeholder. */
export function redact(text: string, vault?: SecretVault): string {
  const hits = findSecrets(text, vault);
  if (hits.length === 0) return text;
  let out = "";
  let cursor = 0;
  for (const h of hits) {
    if (h.index < cursor) {
      // Overlaps a hit we already replaced; extend if it runs further.
      cursor = Math.max(cursor, h.index + h.length);
      continue;
    }
    out += text.slice(cursor, h.index) + `[REDACTED:${h.rule}]`;
    cursor = h.index + h.length;
  }
  return out + text.slice(cursor);
}

/** Deep-redact every string in a JSON-like value. */
export function redactDeep<T>(value: T, vault?: SecretVault): T {
  if (typeof value === "string") return redact(value, vault) as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, vault)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = redactDeep(v, vault);
    return out as T;
  }
  return value;
}
