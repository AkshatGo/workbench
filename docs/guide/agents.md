# Agents

| Agent | How Workbench controls it |
| --- | --- |
| Claude (built in) | Every tool call goes through the gate before it runs. Model requests pass a local redaction hop, so file contents and command output lose their secrets before they leave your computer. Uses your key or Pro credits. |
| Claude Code, Gemini CLI | Run in a throwaway git worktree (your `.env` is not in it). In the `wb` CLI they also call `wb hook` before each tool. Their changes come back file by file as cards. |
| Codex, Aider, OpenCode | Run in a throwaway worktree; their diff comes back file by file as cards. |
| Your own CLI | Add it to `~/.workbench/config.json`: `{ "agents": { "my-agent": "my-agent --prompt {task}" } }`. |

An agent shown as *not installed* is not on your PATH; the toolchain check tells you how to install it.
