# Privacy and security

- **Your code stays with you.** Workbench's server never receives code, diffs, prompts or model output. Model requests go from your computer to Anthropic (your key) or through Workbench's metered endpoint (Pro), which reads only the token counts.
- **Secrets never reach a model.** Known token shapes and every value in your `.env` files are removed from prompts, file contents, command output, cards, logs and commit messages. An automated test plants secrets across a project and checks that none appear in what is sent.
- **Keys live in your keychain.** Your Anthropic key, provider tokens and Workbench session are stored by the OS keychain; the app's window never receives them.
- **Agents are gated.** Reads of `.env` and keys, printing the environment, piped installs, force-pushes and `sudo` are blocked. Cloud, network, delete and install steps are always high-risk cards.
- **Undo everything.** Each accepted step is a commit; undo adds a revert.

The full notice: [privacy](../legal/privacy.md). To report a vulnerability: [SECURITY.md](../../SECURITY.md).
