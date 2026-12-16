# Architecture (stage 0)

## One gate for every agent

```
             ┌──────────── Workbench ────────────┐
 agent ──▶  adapter ──▶  Gate ──▶ policy (allow / ask / deny)
                          │            │
                          │            └─ ask ─▶ Approver (terminal now, desktop UI next) ─▶ step card
                          └─ accepted work ─▶ git checkpoint (Workbench-Step trailer)
```

* **Policy** (`packages/core/src/policy.ts`) is pure and synchronous, so it is exhaustively tested and shared by every path: the in-process SDK hook, `wb hook` for agent CLIs, and later the MCP server and desktop app. It fails closed: unknown tools need a card.
* **Gate** (`gate.ts`) turns a decision into a `StepCard` with a diff preview, asks the `Approver`, and records every call. A tool-use id is answered once even when the SDK asks twice (hook + permission callback).
* **Adapters** (`agents/`):
  * `claude-sdk`: Claude Agent SDK in process. A `PreToolUse` hook and `canUseTool` both route to the gate; `settingSources: []` stops a developer's own allow-rules from bypassing it; the agent's environment is an allowlist, so shell commands cannot see other secrets.
  * CLI agents (`cli.ts`): the CLI runs headless in a throwaway `git worktree` of HEAD. Gitignored files, such as `.env`, are not there. When it finishes, each changed file becomes a card; only accepted files are copied into the project and committed. Claude Code (`--settings` with a `PreToolUse` hook) and Gemini CLI (`.gemini/settings.json` with a `BeforeTool` hook) also ask `wb hook` before each tool, which blocks secrets and high-risk commands during the unattended run.
* **Secrets** (`secrets.ts`): token-shape rules plus a `SecretVault` of known values (the developer's `.env`, keys Workbench stores). Applied to prompts, cards, agent output and commit messages.
* **Keychain** (`keychain.ts`): macOS Keychain, Linux Secret Service, or a 0600 file as a labelled fallback. The desktop app will use Electron `safeStorage`.

## Build Map

`packages/map` parses every JS/TS/Python file with web-tree-sitter into language-neutral `FileFacts` (imports, exports, routes, router prefixes and mounts, tables, fetch calls, env vars, SDK imports), then:

1. turns framework conventions into boxes (Next.js file routing; Express/FastAPI/Flask decorators and calls, with `APIRouter(prefix=)`, `include_router(prefix=)`, `Blueprint(url_prefix=)`, `register_blueprint`, `app.use` resolved);
2. follows local imports (tsconfig `paths`, relative and absolute Python modules) up to 5 levels from each page or route, and links the tables, LLM providers, services and database it reaches, and the API routes a page fetches;
3. labels anything it cannot map as `partial` and falls back to a folder-level map rather than guessing.

## Known gaps, tracked for later stages

* The Claude SDK adapter has been tested against a scripted stand-in for the SDK, not yet against the live API (needs a key). Same for the Claude Code, Codex and Gemini presets.
* Commands run by the built-in agent are gated but not yet sandboxed at the OS level; the SDK sandbox setting is next.
* Map edges are file-level: two routes in one file share connections.
* An MCP server exposing Workbench (map, gate, step cards) to any MCP-capable agent is planned so agents can ask Workbench directly.
