# Architecture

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

## Cleanup

`packages/cleanup` turns several tools into one list a developer can act on:

1. **Analyzers.** knip (JS/TS unused files, exports, packages, unlisted imports), jscpd (copy-paste, any language), deptry (Python packages declared but unused, or imported but undeclared) and vulture (unused Python functions and classes). Python tools run via `uvx` at pinned versions so the developer's environment is untouched. Workbench adds its own checks on top of the Build Map's facts: AI leftovers (files added by commits with the `Workbench-Step` trailer that nothing reaches now, and abandoned names like `route_old.ts`), unreferenced Python modules, debug prints, commented-out code blocks, unfinished stubs and unused keys in `.env.example`.
2. **One finding per problem.** A file that will be deleted is one finding: line-level findings inside it are dropped, and a duplicate it takes part in is folded into its evidence. Ids hash what the finding is (kind, file, the code it quotes), not its line, so they survive edits elsewhere and a rejected finding stays rejected (`.git/workbench/cleanup-ignore.json`).
3. **Fixes are checked, not guessed.** Each fix carries the text it expects to remove; if the code moved, the fix is skipped. Line edits are applied bottom-up per file. Package removal edits `package.json` in place (formatting kept), `pyproject.toml` (PEP 621 and Poetry) and `requirements.txt`.
4. **Quarantine.** Fixes are applied in a separate worktree on a `workbench/cleanup-*` branch and committed as one checkpoint. The project's own checks run there (`typecheck`, `test`, `build` scripts with the detected package manager; `compileall` plus pytest or unittest for Python, using the project's `.venv` if there is one). A failing check is re-run on the original code: if it failed there too, it does not block. Only then is the branch fast-forwarded into the developer's branch; otherwise the tree is untouched and the attempt stays on its branch for inspection.

## Infra and Ship

`packages/infra` puts the developer's own cloud accounts behind one `Provider` interface (`verify`, `plans`, `run`, `meter`). Providers today: GitHub (private repo, push), Neon (Postgres), auth (a generated `AUTH_SECRET` or `SECRET_KEY`, plus manual OAuth keys), Vercel (project, env sync, deployments) and Render (free web service, env vars set one key at a time, deploys). Vercel and Render both implement `Host`; `chooseHost` keeps a linked host, else the developer's choice (`wb host`), else Vercel for Next.js and Render for long-running Express, Flask and FastAPI servers.

1. **Tokens** are verified against the provider, then stored in the OS keychain as `token:<provider>`. HTTP errors are redacted (the token is replaced with `[token]`) and carry a plain hint for 401, 403, 402 and 429.
2. **Plans, not actions.** `Infra.plans()` reads the project (language, framework, data layer, what env is already set, what exists in `.git/workbench/infra.json`) and proposes only what is missing. Each plan becomes a step card through the same gate: the policy returns `ask`/high risk for every `Provision` and `Deploy`, in every mode. The card's preview lists what is created, the env names it sets, the cost and the undo; the developer may edit the name and region only. Plans are recomputed after each step.
3. **Env.** Values are written to `.env.local` for Next.js (else `.env`) with mode 0600, `.gitignore` is checked, names are added to `.env.example`, and the result is one checkpoint. When a host is linked, new keys are pushed to it encrypted. Values never appear on a card, in the UI, in state or in a log.
4. **Push** uses a per-command `http.extraheader` through `GIT_CONFIG_*` environment variables, so the token is never in argv or `.git/config`.
5. **Ship check** runs secrets, pushed, env, env-example, install, leftovers, design, free-tier and the project's own checks (shared with Cleanup's quarantine). **Deploy** runs it, shows a high-risk card, pushes, creates a Vercel production deployment from the Git source and polls it to `READY` or `ERROR`.
6. **Design lint and themes.** Rules for the default generated look; themes are plain data (`@workbench/infra/themes`, safe for the renderer) rendered to CSS variables for light and dark, with Tailwind v4 `@theme` mapping.

## Coach: Idea Room, Recap, Sprint mode

`packages/coach` holds the loop around the code. Model calls go through one `Model` interface (`anthropicModel` uses `@anthropic-ai/sdk` structured outputs with a zod schema and server-side refusal fallback; tests use `scriptedModel`). Every flow works without a key: the developer scores and writes instead.

1. **Idea Room** state is plain data (`IdeaRoomState`), kept by the desktop app in its data folder and by the CLI in memory. Scores are clamped to 1–5, at most three candidates, and the brief's step budget is 70% of the stated hours. `saveBrief` writes `BRIEF.md` and `.git/workbench/brief.json` through a Write card and a checkpoint. `plannedBoxes` turns the brief into dashed map boxes until real ones with the same lane and label exist.
2. **Recap** reads the session record (`.git/workbench/sessions/<id>.json`, with its start commit), builds the map at the start commit in a temporary worktree to diff boxes, and asks the model for questions about the redacted diff. Concepts are normalised and kept in `.git/workbench/ledger.json`; two correct answers mark one as known, and known concepts are excluded from the prompt and from Pair questions. The desktop main process keeps the answer key and returns it only with each result.
3. **Sprint mode** lives in `.git/workbench/sprint.json`. The scope cutter keeps a 30% buffer and drops non-must steps from the end. Keep-warm sends a GET every 10 minutes to the live URL and stops an hour after the deadline.

## Toolchain doctor and Windows

`packages/core/src/doctor.ts` checks the machine and the project before a session, with injected `find` and `run` so every platform is tested on any platform. A check that `blocks` (no git) stops `wb run` and the desktop session; the rest are warnings or failures with a fix. A command fix runs through `applyDoctorFix`: one `Setup` card (policy: always ask, high risk), then each command with its output kept for the card's result. Installs use winget or Homebrew, never sudo.

Every child process goes through `spawnCommand` / `runCommand` in `packages/core/src/proc.ts` (cross-spawn, `shell: false`, `windowsHide`), so `.cmd` shims like `npm.cmd` work on Windows without a shell and arguments with `&`, `|` or quotes stay literal. `findOnPath` honours `PATHEXT` and spots the Microsoft Store `python.exe` stub. Secret file checks normalise Windows names (case, trailing dots and spaces, `:stream` suffixes), and project paths are compared after `realpathSync.native` so 8.3 short names do not escape the root check. Inside Electron, knip and jscpd run with `ELECTRON_RUN_AS_NODE`.

## Installers, updates and crash reports

`apps/desktop/scripts/package.mjs` builds the app, installs only the bundle's externals (grammars, the agent SDK and its native binary, knip, jscpd, electron-updater) into `.stage` at the versions the tests used, strips the grammar packages to their wasm, and runs electron-builder. Releases go to a draft GitHub Release; the developer publishes it.

`UpdateController` (`src/main/updates.ts`) wraps electron-updater with `autoDownload` and `autoInstallOnAppQuit` off. The policy setting decides the rest; `install()` refuses while a session or cloud step is running. `CrashReports` (`src/main/crash.ts`) records main, renderer, window and child-process crashes to the app data folder after scrubbing: URL credentials and query strings first, then `redact` with the project's env values, then the project path, the home folder and other user names in paths. It keeps 20 and sends only when the setting is on and the build has an endpoint (`WB_CRASH_URL` at build time).

## Server, accounts and Pro

`apps/server` (Hono on Node, Postgres; PGlite in tests and `npm run dev`) is the only server. Sign-in is GitHub's device flow run by the server, so neither GitHub's device code nor its token reaches the app. Sessions are random tokens stored as hashes. `GET /me` returns a licence signed with Ed25519 (`packages/licence`), which the app verifies offline with the public key built into the release; it lasts 14 days. Payments: Razorpay subscriptions (INR, UPI Autopay) and Stripe Checkout (USD); only HMAC-verified, once-only webhooks change a plan or grant credits. The credits endpoint is Anthropic-compatible: the app sets its base URL there and sends its session as the key; the server forwards with its own key and debits from `usage` only. `GET /me/export` and `DELETE /me` cover the DPDP rights to access and erasure.

In the app, `src/main/account.ts` holds the session in the keychain and the licence in the data folder. `WorkbenchService.modelAccess()` uses your own key first, then Pro credits.

## No secrets to the model

`ClaudeSdkAdapter` starts a local hop (`packages/core/src/redact-proxy.ts`) for each session and points the SDK's `ANTHROPIC_BASE_URL` at it. The hop redacts the system prompt and every user-side block (tool results carry file contents and command output) with the session's vault, after learning connection-URL passwords from the whole request, then forwards to Anthropic or to Workbench's credits endpoint. Assistant turns pass unchanged so thinking signatures stay valid. Coach models are wrapped in `guardedModel`. `packages/core/test/no-secrets-in-model-requests.test.ts` is the launch criterion.

## Known gaps, tracked for later stages

* The Claude SDK adapter has been tested against a scripted stand-in for the SDK, not yet against the live API (needs a key). Same for the Claude Code, Codex and Gemini presets.
* Commands run by the built-in agent are gated but not yet sandboxed at the OS level; the SDK sandbox setting is next.
* Map edges are file-level: two routes in one file share connections.
* Cleanup removes a package from the manifest but does not rewrite the lockfile; run your install afterwards. Deleting an unused Python function can leave an import it used unused; the next scan reports it.
* Providers are tested against a recorded fake of each API, not yet live (no tokens in CI). Supabase and Railway adapters come later.
* In the desktop app, agent CLIs run diff-only (no per-tool hook yet); the CLI passes `wb hook` to Claude Code and Gemini CLI.
* Installers are built and launched on Linux in CI; macOS and Windows installers are built by the release workflow but need signing certificates to install without warnings. The update feed needs a public releases repo (or the Stage 6 server).
* Payment providers and GitHub sign-in are tested against fakes of their APIs; run each once against its sandbox before launch.
* An MCP server exposing Workbench (map, gate, step cards) to any MCP-capable agent is planned so agents can ask Workbench directly.
