# Workbench

A developer workspace where you build with AI and still understand every line that lands in your project.

Workbench sits on top of your own repo and your own accounts. It works with **any coding agent**: its built-in Claude agent, or the CLI you already use (Claude Code, Codex, Gemini CLI, Aider, OpenCode, or your own command). Whatever the agent, every change shows up as a **step card** you accept or reject, every accepted step is a **git checkpoint** you can undo, and secrets never reach a model.

> Status: **Stage 0 (spike)** of the [plan](https://claude.ai/artifact/6sRX4srBsrK2ESDEGVHbya). The CLI works today; the desktop app comes in stage 1.

## What works now

| Piece | What it does |
| --- | --- |
| Permission gate | Every agent action is allowed, turned into a step card, or blocked. Reads of `.env` and keys, `printenv`, `curl \| sh`, force-pushes, `sudo` and similar are blocked outright. Network, cloud and delete commands are always high risk. |
| Secret redaction | Known token shapes (Anthropic, OpenAI, GitHub, AWS, Stripe, Razorpay, JWTs, DB URLs) and the values in your `.env` are stripped from prompts, cards, logs and commit messages. |
| Git checkpoints | Each accepted step is a commit with a `Workbench-Step` trailer. `wb undo` adds a revert commit; history is never rewritten. |
| Agent adapters | `claude-sdk` gates every tool call in process. Agent CLIs run in a throwaway git worktree (your gitignored `.env` is not in it), and their diff comes back file by file. Claude Code and Gemini CLI also call `wb hook` before each tool. |
| Build Map | tree-sitter maps of Next.js (app and pages router), Express, FastAPI and Flask: pages, API routes with methods and prefixes, Drizzle/SQLAlchemy/SQLModel/Prisma tables, LLM providers, services and deploy targets, with the edges between them. Unknown projects get an honest folder-level map marked `partial`. |

## Try it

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
```

Add your own agent in `~/.workbench/config.json`:

```json
{ "agent": "codex", "agents": { "my-agent": "my-agent --prompt {task}" } }
```

## Layout

```
packages/core   gate, policy, secrets, git checkpoints, keychain, agent adapters
packages/map    Build Map (tree-sitter, JS/TS and Python)
apps/cli        the `wb` command
fixtures/       sample projects used by tests and demos
docs/           architecture notes
```

## Development

```bash
npm test          # vitest, 50+ tests
npm run typecheck
```

CI runs both on Ubuntu, macOS and Windows.
