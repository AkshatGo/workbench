import { resolveInside } from "./paths.ts";
import { isSecretFile } from "./secrets.ts";
import type { GateDecision, Risk, ToolCall } from "./types.ts";

/**
 * The permission gate's rules. Pure and synchronous so it can be tested
 * exhaustively and reused by every agent adapter (in-process SDK, CLI hooks,
 * MCP server).
 *
 * Fail closed: anything not recognised needs a card.
 */

const READ_TOOLS = new Set(["Read", "Glob", "Grep", "LS", "NotebookRead", "TodoWrite", "TodoRead"]);
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const NETWORK_TOOLS = new Set(["WebFetch", "WebSearch"]);

interface CommandRule {
  re: RegExp;
  reason: string;
}

/** Commands that are never run, from any agent. */
const DENY_COMMANDS: CommandRule[] = [
  { re: /\brm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)+(\/|~|\$HOME|\.\.?)(\s|\/?$|\/\*)/, reason: "deletes the home, root or whole project folder" },
  { re: /\brm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)+--no-preserve-root/, reason: "deletes the filesystem root" },
  { re: /\bsudo\b|\bdoas\b|\bsu\s+-?\s*\w*\s*-c\b/, reason: "runs as administrator" },
  { re: /\b(mkfs|fdisk|diskpart|format)\b/, reason: "formats a disk" },
  { re: /\bdd\s+.*\bof=\/dev\//, reason: "writes directly to a device" },
  { re: /:\(\)\s*\{\s*:\|:&\s*\};:/, reason: "fork bomb" },
  { re: /\bchmod\s+(-R\s+)?[0-7]*777\b/, reason: "makes files writable by everyone" },
  { re: /\b(curl|wget|iwr|Invoke-WebRequest)\b[^|;&]*\|\s*(sudo\s+)?(ba|z|da|k|fi)?sh\b/, reason: "pipes a download straight into a shell" },
  { re: /\bgit\s+push\b.*(--force\b|-f\b|--force-with-lease\b|\+\S+)/, reason: "force-pushes and can destroy remote history" },
  { re: /\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f)/, reason: "throws away work; Workbench checkpoints handle rollback" },
  { re: /\bgit\s+(config|remote\s+set-url)\b.*\b(credential|url|insteadOf)\b/, reason: "changes git credentials or remotes" },
  { re: /(^|[\s;&|(])(printenv|env|set|export\s+-p)(\s*$|\s*[|;&>)])/, reason: "prints every environment variable, which exposes secrets" },
  { re: /\$\{?[A-Z0-9_]*(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)[A-Z0-9_]*\}?/, reason: "reads a secret from the environment" },
  { re: /\b(security\s+find-(generic|internet)-password|secret-tool\s+lookup|cmdkey\s+\/list)\b/, reason: "reads the OS keychain" },
  { re: /\bhistory\b.*\b(-c|-w)\b|>\s*~\/\.(bash|zsh)_history/, reason: "edits shell history" },
  { re: /\b(npm|pnpm|yarn)\s+publish\b|\btwine\s+upload\b|\buv\s+publish\b/, reason: "publishes a package to a public registry" },
  { re: /\b(shutdown|reboot|halt|poweroff)\b/, reason: "shuts down the machine" },
];

/** Read-only commands that can run without a card. Matched against the whole command. */
const SAFE_COMMANDS: RegExp[] = [
  /^(ls|pwd|whoami|date|echo|which|wc|head|tail|cat|tree|file|stat|du|df)(\s|$)/,
  /^git\s+(status|log|diff|show|branch|rev-parse|ls-files|blame)(\s|$)/,
  /^(node|python3?|npm|pnpm|yarn|uv|pip|git|tsc)\s+(--version|-v|-V)$/,
  /^(rg|grep|find)\s/,
];

/** Commands that cost money, touch the network or change cloud state: always a high-risk card. */
const HIGH_RISK_COMMANDS: RegExp[] = [
  /\b(vercel|netlify|render|fly|flyctl|railway|heroku|gcloud|aws|az|doctl|neonctl|supabase|wrangler)\b/,
  /\bgit\s+push\b/,
  /\b(curl|wget|ssh|scp|rsync|nc|ncat)\b/,
  /\b(docker|podman|kubectl|terraform|pulumi)\b/,
  /\brm\s+-[a-zA-Z]*r/,
  /\b(drop\s+(table|database)|truncate\s+table)\b/i,
];

/** Shell features that make a "safe" command unsafe (redirection, chaining, substitution). */
const SHELL_COMPOSITION = /[;&|<>`]|\$\(|\$\{/;

export interface PolicyOptions {
  /** Project root. Writes outside it are denied. */
  root: string;
}

export function evaluate(call: ToolCall, opts: PolicyOptions): GateDecision {
  const { tool, input } = call;

  if (READ_TOOLS.has(tool)) return evaluateRead(tool, input, opts);
  if (WRITE_TOOLS.has(tool) || tool === "ApplyChange") return evaluateWrite(input, opts);
  if (tool === "Bash" || tool === "Shell" || tool === "BashOutput") {
    if (tool === "BashOutput") return allow("low", "reads output of a command that already passed the gate");
    return evaluateCommand(String(input.command ?? ""), opts);
  }
  if (tool === "KillShell" || tool === "KillBash") return allow("low", "stops a command the agent started");
  if (NETWORK_TOOLS.has(tool)) return ask("medium", "reaches the internet");
  // Workbench's own cloud steps (create a database, a repo, a host project; deploy). Always a card, never auto-accepted.
  if (tool === "Provision" || tool === "Deploy") return ask("high", tool === "Deploy" ? "puts this version live for your users" : "creates or changes resources in your cloud accounts");
  // Workbench's toolchain doctor: installs software or changes settings on this computer. Always a card.
  if (tool === "Setup") return ask("high", "installs software or changes settings on your computer");
  if (tool.startsWith("mcp__")) return ask("high", "calls an external tool server, which may change cloud state");
  if (tool === "Task" || tool === "Agent") return ask("medium", "starts a sub-agent; its own tool calls still pass this gate");
  return ask("medium", `unknown tool "${tool}"; Workbench asks before anything it does not recognise`);
}

function evaluateRead(tool: string, input: Record<string, unknown>, opts: PolicyOptions): GateDecision {
  const target = firstPath(input);
  if (target) {
    if (isSecretFile(target)) return deny("high", "reads a secrets file; secret values never go to a model");
    const inside = safeResolve(opts.root, target);
    if (!inside) return ask("medium", "reads outside the project folder");
    if (isSecretFile(inside.rel)) return deny("high", "reads a secrets file; secret values never go to a model");
  }
  if (tool === "Grep") {
    const glob = typeof input.glob === "string" ? input.glob : "";
    if (glob && isSecretFile(glob.replace(/^\*\*\//, ""))) {
      return deny("high", "searches inside secrets files; secret values never go to a model");
    }
    if (!glob) {
      // Searching file contents across the repo could print lines from a .env file.
      // Exclude env files unless the agent narrowed the search itself.
      return { kind: "allow", risk: "low", reason: "read-only search (env files excluded)", updatedInput: { ...input, glob: "!**/.env*" } };
    }
  }
  return allow("low", "read-only");
}

function evaluateWrite(input: Record<string, unknown>, opts: PolicyOptions): GateDecision {
  const target = firstPath(input);
  if (!target) return deny("medium", "write without a file path");
  const inside = safeResolve(opts.root, target);
  if (!inside) return deny("high", "writes outside the project folder");
  if (inside.rel === "." ) return deny("high", "writes to the project folder itself");
  if (inside.rel === ".git" || inside.rel.startsWith(".git/")) return deny("high", "writes inside .git; history changes go through checkpoints");
  if (isSecretFile(inside.rel)) return deny("high", "writes a secrets file; Workbench stores secrets in the OS keychain");
  const risky = /(^|\/)(package\.json|pyproject\.toml|requirements[^/]*\.txt|Dockerfile|vercel\.json|render\.yaml|.*\.sql|migrations?\/.*|alembic\/.*)$/i;
  if (risky.test(inside.rel)) return ask("medium", "changes dependencies, deploy config or the database schema");
  return ask("low", "changes a file");
}

export function evaluateCommand(raw: string, _opts?: PolicyOptions): GateDecision {
  const command = raw.trim();
  if (!command) return deny("low", "empty command");
  for (const rule of DENY_COMMANDS) {
    if (rule.re.test(command)) return deny("high", rule.reason);
  }
  if (/(^|[\s'"=/])\.env(\.[\w.-]+)?(?=$|[\s'";|&>)])/.test(command) && !/\.env\.(example|sample|template)\b/.test(command)) {
    return deny("high", "touches a secrets file; secret values never go to a model");
  }
  if (HIGH_RISK_COMMANDS.some((r) => r.test(command))) {
    return ask("high", "uses the network, cloud accounts or deletes files");
  }
  if (!SHELL_COMPOSITION.test(command) && SAFE_COMMANDS.some((r) => r.test(command))) {
    return allow("low", "read-only command");
  }
  if (/^(npm|pnpm|yarn|bun)\s+(i|install|add|remove|uninstall)\b|^(pip|uv)\s+(install|add|remove|pip)\b/.test(command)) {
    return ask("medium", "installs or removes packages");
  }
  return ask("medium", "runs a command");
}

function firstPath(input: Record<string, unknown>): string | null {
  for (const key of ["file_path", "path", "notebook_path", "filePath"]) {
    const v = input[key];
    if (typeof v === "string" && v.length > 0) return v;
  }
  return null;
}

function safeResolve(root: string, p: string) {
  try {
    return resolveInside(root, p);
  } catch {
    return null;
  }
}

const allow = (risk: Risk, reason: string): GateDecision => ({ kind: "allow", risk, reason });
const ask = (risk: Risk, reason: string): GateDecision => ({ kind: "ask", risk, reason });
const deny = (risk: Risk, reason: string): GateDecision => ({ kind: "deny", risk, reason });
