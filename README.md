# Workbench

**Build with AI agents. Understand every step.**

Workbench is a desktop workspace where an AI agent proposes each change as a **step card** on a live map of your project. You accept it, edit it, ask about it, or write it yourself. Every accepted step is a git commit you can undo, and secrets never reach a model. It works with its built-in Claude agent or the agent CLI you already use (Claude Code, Codex, Gemini CLI, Aider, OpenCode, or your own).

**[Try the live demo in your browser](https://workbench-demo-henna.vercel.app/demo/)** (the real interface on a sample project, nothing to install) · **[Download](https://github.com/AkshatGo/workbench/releases/latest)** for macOS, Windows and Linux · [Landing page](https://workbench-demo-henna.vercel.app)

![Workbench demo: a task becomes step cards on the Build Map, then Cleanup, Ship, Recap and the Idea Room](docs/media/demo.gif)

*A student portfolio project: designed and built solo with AI coding help, in TypeScript, as a nine-workspace monorepo with about 190 tests running on Linux, macOS and Windows.*

## Why

Most AI coding tools write a few hundred lines and ask you to click approve. When it breaks, or someone asks how it works, you cannot answer. Developers also lose hours to scattered tooling (database here, deploy there, keys everywhere), to vague ideas with no first step, and to repos full of AI leftovers. Workbench puts all of that in one place and keeps you in charge of every change.

## Architecture

```
+------------- renderer (React, sandboxed) -------------+
|  Build Map . step cards . Cleanup . Ship . Recap      |
+---------------------------+---------------------------+
                            |  IPC (no keys, no Node)
+---------------------------v---------------------------+
|  main process: WorkbenchService                       |
|  gate + policy -- agents -- redaction hop --> model   |
|  git checkpoints   map   cleanup   infra   coach      |
+--------+-------------------+-------------------+------+
         |                   |                   |
     your repo          OS keychain        your cloud accounts
     (git)              (keys, tokens)     (GitHub, Neon, Vercel, Render)
```

* **One gate for every agent.** Each tool call is allowed, turned into a card, or blocked by a policy that fails closed (no shell chaining, no reading `.env`, no `sudo`; cloud, delete and install steps are always high-risk cards). CLI agents run in a throwaway git worktree and their diff comes back file by file.
* **Secrets never reach a model.** Model traffic passes a local redaction hop that strips API keys and `.env` values from file contents and command output; a test plants secrets across a project and checks that none are sent.
* **The map is computed, not guessed.** tree-sitter parses Next.js, Express, FastAPI and Flask projects into pages, routes, tables, AI providers and deploy targets.
* **Cleanup is quarantined.** Fixes are applied on a separate branch and merged only if the project's own tests and build pass.
* **The window holds no secrets.** The React UI runs sandboxed with context isolation; all logic lives in a tested Node service in the main process.

More in [docs/architecture.md](docs/architecture.md).

## Quick start

```bash
git clone https://github.com/AkshatGo/workbench && cd workbench
npm install
npm run build -w @workbench/desktop
npx electron apps/desktop /path/to/any/git/repo     # or open one from the Home screen
```

Add an Anthropic API key in Settings for the built-in agent, or pick an agent CLI you already have at the top. To look around without a key: `npm run dev:web -w @workbench/desktop` and open `http://localhost:5173/#open,run`.

## Install

Download from [Releases](https://github.com/AkshatGo/workbench/releases/latest). The installers are unsigned (a student project without paid certificates), so the system asks once:

* **macOS** (Apple Silicon): open the `.dmg`, drag Workbench to Applications. If macOS says the app is damaged or from an unidentified developer, run `xattr -cr /Applications/Workbench.app` once, then open it.
* **Windows**: run the `.exe`; on the SmartScreen warning click *More info*, then *Run anyway*.
* **Linux**: `chmod +x Workbench-*.AppImage` and run it, or `sudo apt install ./Workbench-*.deb`.

## Screenshots

| | |
| --- | --- |
| ![Cleanup](docs/screenshots/cleanup-paper.png) | ![Ship](docs/screenshots/ship-paper.png) |
| **Cleanup**: findings with evidence, safe fixes pre-selected, applied behind your tests | **Ship**: accounts, cloud steps as cards, env table that never shows values |
| ![Recap](docs/screenshots/recap-ink.png) | ![Idea Room](docs/screenshots/idea-room-paper.png) |
| **Recap** (Ink theme): what changed and questions about it | **Idea Room**: from five vague ideas to a brief with a first slice |

## What works now

| Piece | What it does |
| --- | --- |
| Permission gate | Every agent action is allowed, turned into a step card, or blocked. Reads of `.env` and keys, `printenv`, `curl \| sh`, force-pushes, `sudo` and similar are blocked outright. Network, cloud and delete commands are always high risk. |
| Secret redaction | Known token shapes (Anthropic, OpenAI, GitHub, AWS, Stripe, Razorpay, JWTs, DB URLs) and the values in your `.env` are stripped from prompts, cards, logs and commit messages. |
| Git checkpoints | Each accepted step is a commit with a `Workbench-Step` trailer. `wb undo` adds a revert commit; history is never rewritten. |
| Agent adapters | `claude-sdk` gates every tool call in process. Agent CLIs run in a throwaway git worktree (your gitignored `.env` is not in it), and their diff comes back file by file. Claude Code and Gemini CLI also call `wb hook` before each tool. |
| Cleanup | Finds junk in JS/TS and Python projects: unused files, exports, code and packages, missing packages, copy-pasted blocks, debug prints, commented-out code, unfinished stubs, unused env vars, and **AI leftovers** (files a Workbench agent created that nothing uses, `utils_old.py`-style abandoned attempts). Wraps knip, jscpd, deptry and vulture behind one findings format with evidence and a confidence level. Chosen fixes are applied on a separate branch, your own tests and build run there, and only a green result is merged, as one undoable step. |
| Ship | Connect GitHub, Neon, Vercel or Render (tokens go to the OS keychain), and Workbench proposes the cloud steps your project needs: a private repo, a Postgres database, an auth secret, a Vercel project or a Render web service (with build and start commands worked out for Next.js, Express, Flask or FastAPI) with your env synced. Each is a high-risk step card that lists what it creates, the env names it sets, the cost and how to undo it. Values go only to `.env.local` (gitignored, mode 0600) and the host, never onto a card. **Ship check** looks for committed secrets, unpushed work, env missing on the host, a stale `.env.example`, a broken install, debug leftovers, design lint, free-tier usage and your own tests and build. **Deploy** runs the check, then pushes and deploys to the host after one card. |
| Design lint | Flags the generated-app look: indigo-to-purple gradients, the default Tailwind indigo palette, Inter-only type, placeholder copy, emoji headings, hidden focus rings, missing alt text, low contrast and too many colours. Three starter themes (Drafting, Ledger, Signal) with light and dark tokens, applied as one undoable step. |
| Build Map | tree-sitter maps of Next.js (app and pages router), Express, FastAPI and Flask: pages (including server-rendered templates and static folders), API routes with methods and prefixes (blueprints, `add_url_rule`, routers), Drizzle/Prisma/SQLAlchemy/Flask-SQLAlchemy/SQLModel tables and Mongoose/Sequelize models, LLM providers, services and deploy targets, with the edges between them. Boxes the brief plans but the code lacks are drawn dashed. Unknown projects get an honest folder-level map marked `partial`. |
| Idea Room | A timeboxed 20-minute flow, not a chat: your hours, skills and stack, up to three ideas scored on value and effort (you can change any score, and you pick), then a brief: who it is for, the first slice as timed steps, out of scope and three kill questions. Saved as `BRIEF.md` through a card, or as a new project folder. In an existing repo it asks what to build next from the Build Map. Works without a model too: you score and write it. |
| Recap | After a session: what changed on the map, the decisions you made, and two or three questions about the code that just landed, with the answer key kept out of the UI until you answer. A concept you answer right twice is never asked again. Notes go to `NOTES.md` as one step. The diff is redacted before it reaches the model. |
| Toolchain doctor | Before a session: git (and long paths on Windows), your name on commits, the Node version the project asks for, its package manager, installed packages, uv and the Python env, and folder problems on Windows (OneDrive, spaces, non-ASCII, long paths). Each problem comes with a fix that runs through a Setup card (always high risk), using winget or Homebrew, never sudo. `wb doctor [--fix]`. |
| Installers and updates | Signed installers for macOS (dmg, notarized), Windows (NSIS, per-user) and Linux (AppImage, deb) from one release workflow. Updates are yours to choose: *ask* (default) checks and waits for your click to download and restart, *automatic* installs on quit, *off* never checks. A running step is never cut off. |
| Crash reports | Off by default. Crashes are saved on your computer with secrets, paths, user names and URL credentials removed; you can read each one, exactly as it would be sent, and delete it. Sending only happens if you turn it on. |
| Account and Pro (optional) | Sign in with GitHub (a code, no password). Pro gives monthly model credits so the built-in agent and coach need no key, paid in INR through Razorpay (UPI Autopay or card) or in USD through Stripe. Licences are signed and checked offline. Download or delete your data from Settings. |
| No secrets to the model | The built-in agent's model traffic passes a local redaction hop, so file contents and command output lose their secrets before they leave the computer. An automated test plants secrets across a project and checks that none reach the model API. |
| Sprint mode | A setting for a deadline: a timer, a scope cutter that keeps 30% for deploy and fixes and drops nice-to-haves first, questions off unless you keep them, keep-warm pings so a sleeping free host answers fast for the demo, and a README with the Build Map as its architecture diagram. |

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
* **Idea Room** (compass icon, or *Start from an idea* on Home): the four phases with a timer; value and effort as dots you can click; an editable brief; *Start: <step>* runs the next first-slice step as a normal session and ticks it off when it lands.
* **Recap** (loop icon, marked when a session finishes): map changes, commits, your decisions, and questions you answer with 1–3 or skip with S; then *Save to NOTES.md*.
* **Sprint** (top bar): a timer pill, amber in the last hour; the panel shows the scope cut, keep-warm status and *Write README*.
* **Ship** also chooses the host (Vercel or Render) until one is linked.
* **Toolchain**: a banner over the map when the project will not run on this computer, with one-click fixes through Setup cards; the full list is on Home.
* **Settings** also hold updates (ask, automatic, off, with the current version and a restart button) and crash reports (each one readable before anything is sent). An update waiting shows as a pill in the top bar.
* **Paper** and **Ink** themes, compact or comfortable density, your Anthropic key encrypted by the OS keychain (Electron `safeStorage`), and a per-session budget.

Preview the UI in a browser with sample data: `npm run dev:web -w @workbench/desktop`, then open `http://localhost:5173/#open,run` (or `#open,clean` for Cleanup, `#open,ship` for Ship, `#idea` and `#open,brief` for the Idea Room, `#open,recap`, `#open,sprint,sprintpanel,planned` for Sprint mode).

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
wb host render                    # deploy to Render instead of Vercel (before one is linked)
wb deploy                         # Ship check, then push and deploy to the host
wb design [--json]                # design lint
wb theme list && wb theme apply drafting

wb idea "clinic queue" "recipe scaler" --hours 6    # Idea Room: compare, pick, brief
wb idea --new ~/code/clinic-queue                   # start a new project from the brief
wb run --mode pair "add the queue table"            # Pair asks a quick question on key steps
wb recap                          # what changed, 2-3 questions, notes in NOTES.md
wb sprint start --until 18:00     # timer, scope cut, questions off, keep-warm
wb sprint cut                     # move nice-to-haves out of the first slice
wb readme                         # README.md with the Build Map as a Mermaid diagram
```

Python analyzers run through [uv](https://docs.astral.sh/uv/) (`uvx deptry`, `uvx vulture`, pinned), so nothing is installed into your environment. Without uv, Workbench falls back to `python -m` and tells you which tool it skipped.

Add your own agent in `~/.workbench/config.json`:

```json
{ "agent": "codex", "agents": { "my-agent": "my-agent --prompt {task}" } }
```

## Building installers

```bash
npm run package -w @workbench/desktop             # installers for this OS into apps/desktop/release
npm run package -w @workbench/desktop -- --dir    # unpacked app only, quick check
npm run smoke -w @workbench/desktop -- --packaged # launch the unpacked app on a sample repo
```

Pushing a tag `v<version>` (the version in `apps/desktop/package.json`) runs `.github/workflows/release.yml` on all three systems and uploads the installers and update feed to a **draft** GitHub Release; publish the draft once they check out, and installed apps see the update. Without signing secrets the installers are unsigned and macOS and Windows warn on first run. Secrets the workflow reads: `CSC_LINK`, `CSC_KEY_PASSWORD` (Apple Developer ID certificate, or a Windows PFX), `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` (notarizing), or `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` with variables `WB_AZURE_ENDPOINT`, `WB_AZURE_ACCOUNT`, `WB_AZURE_PROFILE` (Azure Trusted Signing). Variables `WB_RELEASES_REPO` (a public repo for releases, since the update feed must be readable without a token) and `WB_CRASH_URL` (crash endpoint; unset keeps reports local) are optional.

The app ships unpacked (no asar) because agents and analyzers run as child processes from its folder. The Claude agent's native binary is most of the size (about 300 MB).

## Docs

* [User guide](docs/guide/README.md)
* [Server setup](docs/server.md) and [launch checklist](docs/launch.md)
* [Security review](docs/security/review.md), [SECURITY.md](SECURITY.md), [SUPPORT.md](SUPPORT.md)
* Drafts for legal review: [privacy notice](docs/legal/privacy.md), [terms](docs/legal/terms.md)

## Layout

```
packages/licence  signed licences (no dependencies; shared by app and server)
apps/server     Workbench's server: accounts, licences, payments, Pro credits, crash intake (Hono, Postgres)
packages/core   gate, policy, secrets, git checkpoints, keychain, agent adapters
packages/map    Build Map (tree-sitter, JS/TS and Python)
packages/infra  providers (GitHub, Neon, auth, Vercel, Render), host choice, env wiring, Ship check, deploy, design lint, themes
packages/coach  Idea Room, Recap and concept ledger, Sprint mode (model calls through the Anthropic SDK)
packages/cleanup  junk scan (knip, jscpd, deptry, vulture + Workbench checks), fixes, quarantine
apps/cli        the `wb` command
apps/desktop    Electron app: main process (service.ts holds all logic), preload bridge, React UI
fixtures/       sample projects used by tests and demos
docs/           architecture notes
```

## Development

```bash
npm test          # vitest, about 190 tests (core, map, cleanup, infra, coach, CLI, server, desktop backend and UI)
npm run typecheck
```

CI runs both on Ubuntu, macOS and Windows (with uv for the Python analyzers), builds the desktop app, and on Linux launches the real Electron window on a sample repo. The release workflow does the same with the packaged app.
