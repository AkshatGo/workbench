import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { findSecrets, git, isSecretFile } from "@workbench/core";
import { runProjectChecks, scan, type CheckResult, type QuarantineEvent } from "@workbench/cleanup";
import { designLint } from "./design-lint.ts";
import type { Infra } from "./infra.ts";
import { readLocalEnv, localEnvFile, parseEnv } from "./env.ts";
import type { Meter } from "./types.ts";

/**
 * Ship check: everything worth knowing before real users see this version,
 * in the order a developer would want to fix it. "fail" blocks a deploy
 * unless the developer says otherwise on the Deploy card.
 */

export type ShipStatus = "pass" | "warn" | "fail" | "skip";

export interface ShipItem {
  id: string;
  title: string;
  status: ShipStatus;
  /** What Workbench saw. */
  detail: string;
  /** What to do about it, when it is not a pass. */
  fix?: string;
}

export interface ShipReport {
  items: ShipItem[];
  /** No item failed. */
  ready: boolean;
  checks: CheckResult[];
  ms: number;
}

export interface ShipOptions {
  /** Skip running tests and build (quick check). */
  quick?: boolean;
  onEvent?: (e: { type: "item"; item: ShipItem } | QuarantineEvent) => void;
}

export async function shipCheck(infra: Infra, opts: ShipOptions = {}): Promise<ShipReport> {
  const t0 = Date.now();
  const ctx = await infra.context();
  const root = ctx.root;
  const items: ShipItem[] = [];
  const add = (item: ShipItem) => {
    items.push(item);
    opts.onEvent?.({ type: "item", item });
  };

  // 1. Secrets in git: the one mistake that cannot be undone by a redeploy.
  const tracked = (await git(root, ["ls-files", "-z"])).split("\0").filter(Boolean);
  const secretFiles = tracked.filter((f) => isSecretFile(f));
  const leaks: string[] = [];
  for (const f of tracked) {
    if (leaks.length >= 5) break;
    const abs = path.join(root, f);
    let text = "";
    try {
      const buf = readFileSync(abs);
      if (buf.length > 1024 * 1024 || buf.includes(0)) continue;
      text = buf.toString("utf8");
    } catch {
      continue;
    }
    const hit = findSecrets(text, infra.vault)[0];
    if (hit) leaks.push(`${f}:${text.slice(0, hit.index).split("\n").length} (${hit.rule})`);
  }
  add(
    secretFiles.length || leaks.length
      ? { id: "secrets", title: "No secrets in git", status: "fail", detail: [secretFiles.length ? `Tracked secrets files: ${secretFiles.join(", ")}.` : "", leaks.length ? `Secret-looking values in ${leaks.join(", ")}.` : ""].filter(Boolean).join(" "), fix: "Remove them from git (git rm --cached), add them to .gitignore, and rotate every key that was committed: it is in history now." }
      : { id: "secrets", title: "No secrets in git", status: "pass", detail: `${tracked.length} tracked files checked.` },
  );

  // 2. What will be deployed is what is on GitHub.
  const dirty = (await git(root, ["status", "--porcelain"])).trim();
  let ahead = -1;
  try {
    ahead = Number((await git(root, ["rev-list", "--count", "@{u}..HEAD"])).trim());
  } catch {
    ahead = -1;
  }
  add(
    !ctx.github
      ? { id: "pushed", title: "Code is on GitHub", status: "warn", detail: "No GitHub remote yet.", fix: "Accept the “Create private GitHub repo” step under Next steps on the Ship screen (or `wb provision`)." }
      : ahead > 0 || ahead < 0
        ? { id: "pushed", title: "Code is on GitHub", status: "fail", detail: ahead > 0 ? `${ahead} commit${ahead === 1 ? "" : "s"} not pushed to ${ctx.github.owner}/${ctx.github.repo}.` : `${ctx.branch} has no upstream branch.`, fix: `Push ${ctx.branch}; the deploy builds from GitHub. Deploy pushes it for you.` }
        : { id: "pushed", title: "Code is on GitHub", status: dirty ? "warn" : "pass", detail: dirty ? "Pushed, but you have uncommitted changes that will not ship." : `${ctx.branch} matches ${ctx.github.owner}/${ctx.github.repo}.`, fix: dirty ? "Commit what should ship, or stash it." : undefined },
  );

  // 3. Env: every value the code reads is set here, on the host, and named in .env.example.
  const local = readLocalEnv(root, localEnvFile(ctx));
  const exampleKeys = new Set(Object.keys(parseEnv(existsSync(path.join(root, ".env.example")) ? readFileSync(path.join(root, ".env.example"), "utf8") : "")));
  const status = await infra.status();
  const needed = status.env;
  const missingLocal = needed.filter((e) => !e.local).map((e) => e.key);
  const missingHost = needed.filter((e) => e.host === false).map((e) => e.key);
  const missingExample = needed.filter((e) => !exampleKeys.has(e.key)).map((e) => e.key);
  add(
    needed.length === 0
      ? { id: "env", title: "Env vars set everywhere", status: "pass", detail: "The code reads no env vars." }
      : missingHost.length
        ? { id: "env", title: "Env vars set everywhere", status: "fail", detail: `Missing on the host: ${missingHost.join(", ")}. The live app will fail where it reads them.`, fix: `Accept “Set env vars on ${status.host === "vercel" ? "Vercel" : "Render"}” under Next steps on the Ship screen (or \`wb provision\`).` }
        : missingLocal.length
          ? { id: "env", title: "Env vars set everywhere", status: "warn", detail: `Not set in ${status.envFile}: ${missingLocal.join(", ")}.`, fix: `Add them to ${status.envFile}, or provision them under Next steps on the Ship screen (or wb provision).` }
          : { id: "env", title: "Env vars set everywhere", status: needed.some((e) => e.host === null) ? "warn" : "pass", detail: needed.some((e) => e.host === null) ? `All ${needed.length} set locally; no host to check yet.` : `All ${needed.length} set locally and on the host.` },
  );
  add(
    missingExample.length
      ? { id: "env-example", title: ".env.example lists every key", status: "warn", detail: `Missing: ${missingExample.join(", ")}.`, fix: "Add the names (no values) so the next developer knows what to set." }
      : { id: "env-example", title: ".env.example lists every key", status: "pass", detail: needed.length ? `${needed.length} keys listed.` : "Nothing to list." },
  );
  void local;

  // 4. Install from scratch works: lockfile and declared packages.
  const lock = ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb", "uv.lock", "poetry.lock", "requirements.txt"].find((f) => existsSync(path.join(root, f)));
  const junk = await scan(root, { tools: { jscpd: false } }).catch(() => null);
  const missingDeps = junk?.findings.filter((f) => f.kind === "missing-dependency") ?? [];
  add(
    missingDeps.length
      ? { id: "install", title: "A fresh install works", status: "fail", detail: missingDeps.map((f) => f.title).join("; ") + ".", fix: "Add each package to your manifest; it works locally only because something else installed it." }
      : !lock
        ? { id: "install", title: "A fresh install works", status: "warn", detail: "No lockfile, so the host may install different versions than you tested.", fix: "Commit your lockfile (package-lock.json, uv.lock, …)." }
        : { id: "install", title: "A fresh install works", status: "pass", detail: `${lock} committed; every import is declared.` },
  );

  // 5. Leftovers users would see or that would leak.
  const visible = junk?.findings.filter((f) => (f.kind === "debug-print" || f.kind === "stub") && f.confidence === "high") ?? [];
  const stubs = junk?.findings.filter((f) => f.kind === "stub") ?? [];
  add(
    visible.length || stubs.length
      ? { id: "leftovers", title: "No debug prints or unfinished stubs", status: "warn", detail: `${visible.filter((f) => f.kind === "debug-print").length} debug prints, ${stubs.length} unfinished stubs.`, fix: "Open Cleanup to remove them safely." }
      : { id: "leftovers", title: "No debug prints or unfinished stubs", status: junk ? "pass" : "skip", detail: junk ? "None found." : "Cleanup scan did not run." },
  );

  // 6. Design and accessibility.
  const design = designLint(root);
  const errors = design.filter((d) => d.severity === "error");
  add(
    errors.length
      ? { id: "design", title: "Accessible, not generic", status: "warn", detail: `${errors.length} accessibility problem${errors.length === 1 ? "" : "s"} (${[...new Set(errors.map((e) => e.rule))].join(", ")}), ${design.length - errors.length} style warnings.`, fix: "Open Design lint for each one and why it matters." }
      : { id: "design", title: "Accessible, not generic", status: design.length ? "warn" : "pass", detail: design.length ? `${design.length} style warnings (${[...new Set(design.map((d) => d.rule))].join(", ")}).` : "No problems found.", fix: design.length ? "Optional: see Design lint." : undefined },
  );

  // 7. Free-tier headroom.
  const meters = await infra.meter();
  const tight = meters.filter((m) => m.used / m.limit >= 0.8);
  add(
    meters.length === 0
      ? { id: "free-tier", title: "Room left on free tiers", status: "skip", detail: "No connected services to measure yet." }
      : tight.length
        ? { id: "free-tier", title: "Room left on free tiers", status: tight.some((m) => m.used >= m.limit) ? "fail" : "warn", detail: tight.map(meterText).join("; ") + ".", fix: "Upgrade the plan, or cut usage before launch traffic arrives." }
        : { id: "free-tier", title: "Room left on free tiers", status: "pass", detail: meters.map(meterText).join("; ") + "." },
  );

  // 8. The project's own tests and build, on a clean copy of HEAD.
  let checks: CheckResult[] = [];
  if (opts.quick) add({ id: "checks", title: "Tests and build pass", status: "skip", detail: "Quick check: not run." });
  else {
    checks = await runProjectChecks(root, { onEvent: (e) => opts.onEvent?.(e) });
    const failed = checks.filter((c) => !c.ok);
    add(
      checks.length === 0
        ? { id: "checks", title: "Tests and build pass", status: "warn", detail: "No test or build command found.", fix: "Add a build script (and a test); the host will run the build anyway." }
        : failed.length
          ? { id: "checks", title: "Tests and build pass", status: "fail", detail: `${failed.map((c) => c.command).join(", ")} failed on a clean copy of HEAD.`, fix: "Fix them before shipping; the host build runs the same commands." }
          : { id: "checks", title: "Tests and build pass", status: "pass", detail: checks.map((c) => `${c.command} ${(c.ms / 1000).toFixed(1)}s`).join(", ") + "." },
    );
  }

  return { items, ready: !items.some((i) => i.status === "fail"), checks, ms: Date.now() - t0 };
}

export const meterText = (m: Meter) => `${m.label} ${fmt(m.used)}/${fmt(m.limit)} ${m.unit}${m.period === "monthly" ? " this month" : m.period === "daily" ? " today" : ""}`;
const fmt = (n: number) => (n >= 100 ? Math.round(n).toLocaleString("en-US") : String(Math.round(n * 10) / 10));
