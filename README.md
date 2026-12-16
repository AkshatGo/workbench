# Workbench

A developer workspace where you build with AI and still understand every line that lands in your project.

Workbench sits on top of your own repo and your own accounts. It works with **any coding agent**: its built-in Claude agent, or the CLI you already use (Claude Code, Codex, Gemini CLI, Aider, OpenCode, or your own command). Whatever the agent, every change shows up as a **step card** you accept or reject, every accepted step is a **git checkpoint** you can undo, and secrets never reach a model.

> Status: **Stage 2 (Cleanup)** of the [plan](https://claude.ai/artifact/6sRX4srBsrK2ESDEGVHbya): the `wb` CLI and the desktop app both work, and both can clean a messy repo safely.

![Workbench workspace: the Build Map in the middle, the agent's next step as a card on the right](docs/screenshots/workspace-paper.png)

## What works now

| Piece | What it does |
| --- | --- |
| Permission gate | Every agent action is allowed, turned into a step card, or blocked. Reads of `.env` and keys, `printenv`, `curl \| sh`, force-pushes, `sudo` and similar are blocked outright. Network, cloud and delete commands are always high risk. |
| Secret redaction | Known token shapes (Anthropic, OpenAI, GitHub, AWS, Stripe, Razorpay, JWTs, DB URLs) and the values in your `.env` are stripped from prompts, cards, logs and commit messages. |
| Git checkpoints | Each accepted step is a commit with a `Workbench-Step` trailer. `wb undo` adds a revert commit; history is never rewritten. |
| Agent adapters | `claude-sdk` gates every tool call in process. Agent CLIs run in a throwaway git worktree (your gitignored `.env` is not in it), and their diff comes back file by file. Claude Code and Gemini CLI also call `wb hook` before each tool. |
| Cleanup | Finds junk in JS/TS and Python projects: unused files, exports, code and packages, missing packages, copy-pasted blocks, debug prints, commented-out code, unfinished stubs, unused env vars, and **AI leftovers** (files a Workbench agent created that nothing uses, `utils_old.py`-style abandoned attempts). Wraps knip, jscpd, deptry and vulture behind one findings format with evidence and a confidence level. Chosen fixes are applied on a separate branch, your own tests and build run there, and only a green result is merged, as one undoable step. |
| Ship | Connect GitHub, Neon, Vercel (tokens go to the OS keychain), and Workbench proposes the cloud steps your project needs: a private repo, a Postgres database, an auth secret, a Vercel project with your env synced. Each is a high-risk step card that lists what it creates, the env names it sets, the cost and how to undo it. Values go only to `.env.local` (gitignored, mode 0600) and the host, never onto a card. **Ship check** looks for committed secrets, unpushed work, env missing on the host, a stale `.env.example`, a broken install, debug leftovers, design lint, free-tier usage and your own tests and build. **Deploy** runs the check, then pushes and deploys to Vercel production after one card. |
| Design lint | Flags the generated-app look: indigo-to-purple gradients, the default Tailwind indigo palette, Inter-only type, placeholder copy, emoji headings, hidden focus rings, missing alt text, low contrast and too many colours. Three starter themes (Drafting, Ledger, Signal) with light and dark tokens, applied as one undoable step. |
| Build Map | tree-sitter maps of Next.js (app and pages router), Express, FastAPI and Flask: pages, API routes with methods and prefixes, Drizzle/SQLAlchemy/SQLModel/Prisma tables, LLM providers, services and deploy targets, with the edges between them. Unknown projects get an honest folder-level map marked `partial`. |

## Desktop app

```bash
npm install
npm run build -w @workbench/desktop
npx electron apps/desktop /path/to/your/repo     # or open a repo from the Home screen
```

* **Build Map** in the centre: pages, routes, tables, AI and deploy, with the box the current step touches outlined in vermilion. Click a box to read its code and mark it **mine**; the agent must then ask before touching it, in any mode.
* **Step stack** on the right: what the step does, why it needs you, the files, the risk and the diff. **Accept** (A), **Edit** (E) the agent's version before it lands, **Ask** (?) a question, **Reject** (R) with a note the agent reads, or **I'll write it** (W).
* **Modes**: *Pilot* lets low-risk edits through on their own; *Pair* reviews everything and asks a one-line question on key steps (auth, data model, prompts, payments); *Learn* has the agent leave design decisions as stubs for you.
* **Timeline**: every finished session is a commit; undo any of them.
* **Cleanup** (broom icon, with the junk count): findings grouped by kind, each with why Workbench thinks so and what could make it wrong. Safe fixes are pre-selected; code you marked as yours never is. **Keep** tells Workbench a finding is not junk, for good. **Clean on a branch** shows each check as it runs and merges only if they pass. A check that was already failing before the cleanup is reported but does not block it.
* **Ship** (arrow icon, with a red count when the last check failed): accounts, next cloud steps (**Review N steps** puts them in the step stack), an env table that shows where each key is set but never its value, free-tier meters, the Ship check, Deploy, design lint and starter themes.
* **Paper** and **Ink** themes, compact or comfortable density, your Anthropic key encrypted by the OS keychain (Electron `safeStorage`), and a per-session budget.

Preview the UI in a browser with sample data: `npm run dev:web -w @workbench/desktop`, then open `http://localhost:5173/#open,run` (or `#open,clean` for Cleanup, `#open,ship` for Ship).

![Cleanup: findings with evidence, safe fixes pre-selected, checks run on a branch before merging](docs/screenshots/cleanup-paper.png)

![Ship: accounts, next cloud steps, env table, Ship check, design lint and starter themes](docs/screenshots/ship-paper.png)

## Try the CLI

```bash
npm install
alias wb="node $PWD/apps/cli/bin/wb.mjs"

wb map fixtures/next-rag          # the Build Map of a sample Next.js RAG app
wb map fixtures/fastapi-rag       # the same app in FastAPI
wb agents                         # which agents are installed
wb check "cat .env"               # what the gate would do with a command

wb key set                        # store your Anthropic key in the OS keychain
cd your-project && wb run "add a /health route"              # built-in Claude agent
wb run -a claude-code "add input validation to POST /ask"     # or any agent CLI
wb log && wb undo <sha>

wb clean                          # list junk with ids, evidence and confidence
wb clean --fix 8ea8c23 1001c2a    # fix these on a branch; tests and build must pass to merge
wb clean --fix-safe               # every high-confidence fix outside code you own
wb clean --ignore 78fe9e5         # not junk: never raise it again

wb infra                          # accounts, cloud resources, env, next steps
wb connect neon                   # paste a token (hidden); stored in the OS keychain
wb provision                      # each cloud step as a card: accept, edit name/region, reject
wb meter                          # free-tier usage for Neon and Vercel
wb ship [--quick]                 # Ship check: secrets, env, install, leftovers, design, tests, build
wb deploy                         # Ship check, then push and deploy to Vercel production
wb design [--json]                # design lint
wb theme list && wb theme apply drafting
```

Python analyzers run through [uv](https://docs.astral.sh/uv/) (`uvx deptry`, `uvx vulture`, pinned), so nothing is installed into your environment. Without uv, Workbench falls back to `python -m` and tells you which tool it skipped.

Add your own agent in `~/.workbench/config.json`:

```json
{ "agent": "codex", "agents": { "my-agent": "my-agent --prompt {task}" } }
```

## Layout

```
packages/core   gate, policy, secrets, git checkpoints, keychain, agent adapters
packages/map    Build Map (tree-sitter, JS/TS and Python)
packages/infra  providers (GitHub, Neon, auth, Vercel), env wiring, Ship check, deploy, design lint, themes
packages/cleanup  junk scan (knip, jscpd, deptry, vulture + Workbench checks), fixes, quarantine
apps/cli        the `wb` command
apps/desktop    Electron app: main process (service.ts holds all logic), preload bridge, React UI
fixtures/       sample projects used by tests and demos
docs/           architecture notes
```

## Development

```bash
npm test          # vitest, about 90 tests (core, map, cleanup, CLI, desktop backend and UI)
npm run typecheck
```

CI runs both on Ubuntu, macOS and Windows (with uv for the Python analyzers), builds the desktop app, and on Linux launches the real Electron window on a sample repo.
