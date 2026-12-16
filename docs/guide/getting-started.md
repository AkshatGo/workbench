# Get started

## Install

Download the installer for your system from the releases page: `.dmg` for macOS, `.exe` for Windows, `.AppImage` or `.deb` for Linux. Workbench updates itself only when you say so (Settings → Updates).

## Open a project

Workbench works on a git repository, because every step it makes is a commit you can undo. From Home, click **Open a repo** and pick the folder. A folder without git gets a clear message: run `git init` and make a first commit.

When the project opens:

- The **Build Map** fills the middle: your pages, API routes, tables, AI providers and deploy targets.
- The **toolchain** check runs. If something will stop the project from running here (packages not installed, no Python env, git missing), a banner sits at the bottom of the map with a **Fix** for each item. Every fix is a card showing the exact command first.

## Pick how the agent gets its model

- **Your own Anthropic key**: Settings → Anthropic API key. It is stored by your OS keychain and sent only to Anthropic.
- **Workbench Pro**: sign in and use monthly credits; no key needed.
- **Your own agent CLI**: pick Claude Code, Codex, Gemini CLI, Aider or OpenCode at the top; they use their own sign-in.

## Your first step

Type one change in the box on the right, for example *"Add rate limiting to POST /api/ask"*, and press **Ctrl+Enter**. The agent's proposals arrive as cards. Read one, then press **A** to accept, **E** to edit, **?** to ask, **R** to reject with a note, or **W** to write it yourself. When the session ends, the accepted steps become one commit on the Timeline.

## Without the app

The `wb` command does the same from a terminal: `wb run "task"`, `wb doctor`, `wb clean`, `wb ship`, `wb idea`, `wb recap`. Run `wb --help` for the list.
