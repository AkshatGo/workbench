# Step cards and modes

Every action an agent wants to take passes one gate. It is allowed, turned into a card, or blocked.

**A card shows** what the step does, why it needs you, the files, the risk (low, medium, high), and the diff. High risk always means a card, in every mode: network, cloud, deletes, installs, provisioning and deploys.

**Blocked outright**: reading `.env` files and keys, printing the environment, piping downloads into a shell, force-pushes, `sudo`, and commands chained with `;`, `|`, `>` or `$(`.

## Modes

| Mode | For | What changes |
| --- | --- | --- |
| Pilot | Speed | Low-risk edits go through on their own; you review the rest. |
| Pair | The default | Every step is a card. On key steps (auth, data model, prompts, payments) a one-line question checks you follow. |
| Learn | Understanding | The agent leaves design decisions as stubs for you to write, and explains the step. |

## Code you own

Click a box on the map, or a file in a card, and mark it **mine**. The agent must then ask before touching it, in any mode, and Cleanup never pre-selects a fix in it.

## Undo

The Timeline lists every session as a commit. **Undo** adds a revert commit: history is never rewritten.
