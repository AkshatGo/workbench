import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { git, STEP_TRAILER } from "@workbench/core";
import { nextRoute, type ProjectFacts } from "@workbench/map";
import type { Finding } from "../types.ts";

/**
 * Workbench's own checks. The one no generic linter has: it knows which files
 * its agent created, so it can find the agent's abandoned work.
 */

type Draft = Omit<Finding, "id">;

const ABANDONED = /(?:[_-](?:old|copy|backup|bak|orig|tmp|new|draft|v\d+)|\s\(?copy\)?|\.bak|\.orig)\.(?:m?[jt]sx?|py)$/i;
const STUB = /TODO:?\s*(implement|fill in|finish)|throw new Error\(["'`]not implemented|raise NotImplementedError\b(?!.*abstract)|^pass\s*#\s*TODO|\.\.\.\s*(rest of|existing|remaining) (the )?code|your[-_ ]api[-_ ]key[-_ ]here|<your[-_ ][a-z_ -]+>/i;
const TEST_FILE = /(^|\/)(test|tests|__tests__|spec)\/|\.(test|spec)\.[jt]sx?$|(^|\/)test_[^/]*\.py$|_test\.py$|(^|\/)conftest\.py$/;
const SCRIPT_FILE = /(^|\/)(scripts?|bin|cli|tools|examples?)\//;
const CONFIG_FILE = /(^|\/)[^/]+\.config\.[cm]?[jt]s$|(^|\/)(manage|setup|noxfile|tasks|fabfile)\.py$/;
const PY_ENTRY = /(^|\/)(main|app|wsgi|asgi|server|run|__main__|__init__)\.py$/;
const MIGRATION = /(^|\/)(migrations?|alembic|versions)\//;

/** Files the Workbench agent added, from commits with the Workbench-Step trailer. */
export async function agentCreatedFiles(root: string): Promise<Set<string>> {
  try {
    const out = await git(root, ["log", "--diff-filter=A", "--name-only", "--format=", `--grep=^${STEP_TRAILER}: `]);
    return new Set(out.split("\n").map((l) => l.trim()).filter(Boolean));
  } catch {
    return new Set();
  }
}

export function referencedFiles(pf: ProjectFacts): Set<string> {
  const used = new Set<string>();
  for (const [file, f] of pf.facts) {
    for (const imp of f.imports) {
      const t = pf.resolver.resolve(file, imp.source, f.lang);
      if (t && t !== file) used.add(t);
      // `from . import users` style submodule imports
      if (f.lang === "python") for (const n of imp.names) {
        const sub = pf.resolver.resolve(file, `${imp.source}${imp.source.endsWith(".") ? "" : "."}${n}`, "python");
        if (sub && sub !== file) used.add(sub);
      }
    }
  }
  return used;
}

function isEntry(rel: string, pkg: string, text: string): boolean {
  if (TEST_FILE.test(rel) || CONFIG_FILE.test(rel) || MIGRATION.test(rel) || SCRIPT_FILE.test(rel)) return true;
  if (nextRoute(rel)) return true;
  if (/(^|\/)(middleware|instrumentation)\.[jt]s$|(^|\/)app\/(layout|loading|error|not-found|template|default)\.[jt]sx?$/.test(rel)) return true;
  if (rel.endsWith(".py") && (PY_ENTRY.test(rel) || /if\s+__name__\s*==\s*["']__main__["']/.test(text))) return true;
  if (pkg.includes(`"${rel}"`) || pkg.includes(`"./${rel}"`)) return true;
  return false;
}

export function leftovers(pf: ProjectFacts, agentMade: Set<string>): Draft[] {
  const out: Draft[] = [];
  const pkg = safeRead(path.join(pf.root, "package.json"));
  const used = referencedFiles(pf);
  const sources = [...pf.facts.keys()];
  const texts = new Map(sources.map((f) => [f, safeRead(path.join(pf.root, f))]));
  const allText = [...texts.values()].join("\n");

  for (const rel of sources) {
    const text = texts.get(rel) ?? "";
    const unreferenced = !used.has(rel) && !isEntry(rel, pkg, text);
    const stem = path.basename(rel).replace(/\.[^.]+$/, "");
    const named = unreferenced && new RegExp(`["'\`/]${escape(stem)}["'\`.]`).test(allText.replace(text, ""));

    // 1. Files the agent created that nothing uses.
    if (agentMade.has(rel) && unreferenced) {
      out.push({
        kind: "ai-leftover",
        title: `${rel} was created by the agent and nothing uses it`,
        file: rel,
        evidence: "A Workbench step added this file, and no import or entry point reaches it now. It is likely an abandoned attempt.",
        confidence: named ? "low" : "high",
        caution: named ? `Its name "${stem}" appears as text elsewhere, so it may be loaded by name.` : "If you meant to wire it in later, reject this and Workbench will not ask again.",
        fix: { type: "delete-file", path: rel },
        source: "workbench",
        agentMade: true,
      });
      continue;
    }
    // 2. Abandoned attempts by name: utils_old.py, route-v2.ts, page copy.tsx.
    if (ABANDONED.test(rel) && unreferenced) {
      out.push({
        kind: "ai-leftover",
        title: `${rel} looks like an abandoned attempt`,
        file: rel,
        evidence: `The name ends in "${(ABANDONED.exec(rel)?.[0] ?? "").replace(/\.[^.]+$/, "")}" and nothing imports it.`,
        confidence: named ? "low" : "high",
        caution: named ? `Its name "${stem}" appears as text elsewhere, so it may be loaded by name.` : undefined,
        fix: { type: "delete-file", path: rel },
        source: "workbench",
        agentMade: agentMade.has(rel),
      });
      continue;
    }
    // Python has no knip: report other unreferenced modules here (JS ones come from knip).
    if (rel.endsWith(".py") && unreferenced) {
      out.push({
        kind: "unused-file",
        title: `${rel} is not imported anywhere`,
        file: rel,
        evidence: "No module imports it and it is not an entry point (main, app, tests, scripts, migrations).",
        confidence: named ? "low" : "medium",
        caution: "Modules loaded by a string path (Celery tasks, Django apps, plugin settings) look unused.",
        fix: { type: "delete-file", path: rel },
        source: "workbench",
      });
    }

    const lines = text.split("\n");
    const isPy = rel.endsWith(".py");
    const quiet = TEST_FILE.test(rel) || SCRIPT_FILE.test(rel) || (isPy && /if\s+__name__\s*==/.test(text));
    let lastStub = -2;
    lines.forEach((raw, i) => {
      const line = raw.trim();
      // 3. Stubs and placeholders an agent left behind (one finding per spot, not per line).
      if (i - lastStub > 1 && STUB.test(line)) {
        out.push({
          kind: "stub",
          title: `Unfinished stub in ${rel}:${i + 1}`,
          file: rel,
          line: i + 1,
          evidence: `\`${clip(line)}\` is a placeholder, so this code does nothing useful yet.`,
          confidence: "medium",
          caution: "Finish it or delete the function; Workbench does not guess which.",
          source: "workbench",
          agentMade: agentMade.has(rel),
        });
        lastStub = i;
      } else if (i - lastStub === 1 && STUB.test(line)) lastStub = i;
      // 4. Debug output left in app code.
      if (!quiet) {
        const debugJs = !isPy && /^(console\.(log|debug)\(.*\);?|debugger;?)$/.test(line);
        const debugPy = isPy && /^(print\(.*\)|breakpoint\(\)|import pdb; ?pdb\.set_trace\(\)|pdb\.set_trace\(\))$/.test(line);
        if ((debugJs || debugPy) && balanced(line)) {
          out.push({
            kind: "debug-print",
            title: `Debug output in ${rel}:${i + 1}`,
            file: rel,
            line: i + 1,
            evidence: `\`${clip(line)}\` prints from app code, which clutters logs and can leak data.`,
            confidence: /debug|here|xxx|test|^debugger|breakpoint|pdb/i.test(line) ? "high" : "medium",
            caution: "If this output is intentional, use a logger instead so it can be turned off.",
            fix: { type: "remove-lines", path: rel, start: i + 1, end: i + 1, expect: raw },
            source: "workbench",
          });
        }
      }
    });

    // 5. Commented-out code blocks (3+ lines that read as code).
    for (const block of commentedBlocks(lines, isPy)) {
      out.push({
        kind: "commented-code",
        title: `${block.end - block.start + 1} lines of commented-out code in ${rel}`,
        file: rel,
        line: block.start,
        evidence: "Git already remembers old code; commented copies go stale and confuse readers.",
        confidence: block.end - block.start >= 4 ? "high" : "medium",
        fix: { type: "remove-lines", path: rel, start: block.start, end: block.end, expect: lines.slice(block.start - 1, block.end).join("\n") },
        source: "workbench",
      });
    }
  }

  // 6. Env vars in the template that no code reads.
  for (const tpl of [".env.example", ".env.sample", ".env.template"]) {
    const body = safeRead(path.join(pf.root, tpl));
    if (!body) continue;
    const configText = ["next.config.js", "next.config.mjs", "next.config.ts", "vercel.json", "render.yaml", "docker-compose.yml", "docker-compose.yaml", "Dockerfile", "fly.toml"].map((f) => safeRead(path.join(pf.root, f))).join("\n");
    const envUsed = new Set([...pf.facts.values()].flatMap((f) => f.env));
    body.split("\n").forEach((raw, i) => {
      const m = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/.exec(raw);
      if (!m) return;
      const key = m[1]!;
      if (envUsed.has(key) || new RegExp(`\\b${key}\\b`).test(allText) || new RegExp(`\\b${key}\\b`).test(configText)) return;
      if (/^(NODE_ENV|PORT|HOST|NEXT_PUBLIC_.*|VITE_.*|PYTHONPATH|TZ|LOG_LEVEL|DEBUG)$/.test(key) && !/OLD|LEGACY|DEPRECATED/.test(key)) return;
      out.push({
        kind: "unused-env",
        title: `${key} is in ${tpl} but no code reads it`,
        file: tpl,
        line: i + 1,
        evidence: `No source or deploy config mentions ${key}. New developers will still be asked to set it.`,
        confidence: "medium",
        caution: "Variables read by a library or a hosting platform directly (not by your code) look unused.",
        fix: { type: "remove-lines", path: tpl, start: i + 1, end: i + 1, expect: raw },
        source: "workbench",
      });
    });
  }
  return out;
}

const CODE_JS = /^(const|let|var|function|return|if|for|while|import|export|class|await|try|catch|\}|\{)\b|[;{}]\s*$|\)\s*;?\s*$|=>/;
const CODE_PY = /^(def|class|return|import|from|for|if|elif|else|while|try|except|with|raise|yield|async|await)\b|[:)\]]\s*$|^\w+(\.\w+)*\s*[+\-*/]?=\s*\S/;

export function commentedBlocks(lines: string[], isPy: boolean): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  const prefix = isPy ? /^\s*#\s?/ : /^\s*\/\/\s?/;
  let i = 0;
  while (i < lines.length) {
    if (!prefix.test(lines[i]!) || (isPy && /^\s*#!|^\s*#\s*(type:|noqa|pragma|-\*-)/.test(lines[i]!))) {
      i++;
      continue;
    }
    let j = i;
    while (j < lines.length && prefix.test(lines[j]!)) j++;
    const block = lines.slice(i, j).map((l) => l.replace(prefix, "").trim());
    const codeLike = block.filter((l) => l && (isPy ? CODE_PY : CODE_JS).test(l)).length;
    const nonEmpty = block.filter(Boolean).length;
    // Skip the file header (licences, module docs) and prose comments.
    if (j - i >= 3 && i > 0 && nonEmpty > 0 && codeLike / nonEmpty >= 0.6) out.push({ start: i + 1, end: j });
    i = j;
  }
  return out;
}

const balanced = (s: string) => {
  let d = 0;
  for (const ch of s) {
    if (ch === "(") d++;
    else if (ch === ")") d--;
  }
  return d === 0;
};
const clip = (s: string) => (s.length > 70 ? s.slice(0, 69) + "…" : s);
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function safeRead(p: string): string {
  try {
    return existsSync(p) ? readFileSync(p, "utf8") : "";
  } catch {
    return "";
  }
}
