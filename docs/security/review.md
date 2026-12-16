# Security review

Internal review, 2026-12-16, before the external review the launch plan requires. It lists what Workbench protects, how, what this review found and fixed, and what the external reviewer should look at first.

## What we protect

| Asset | Where it lives | Threat |
| --- | --- | --- |
| The developer's code | Their computer, their git host | Leaking to Workbench, to a model beyond what the task needs, or being changed without consent |
| Secrets (`.env` values, API keys, provider tokens, the Workbench session) | OS keychain, the project's `.env` files | Reaching a model, a card, a log, a crash report or a commit |
| Cloud accounts (GitHub, Neon, Vercel, Render) | Provider tokens in the keychain | An agent provisioning, deploying or deleting without a card |
| The developer's machine | | An agent running destructive or privileged commands |
| Payments and Pro credits | Razorpay, Stripe, the server's database | Forged upgrades, double charges, free use of paid credits |
| Personal data (GitHub id, login, email, usage numbers) | The server's database | Over-collection, leaks, ignoring DPDP rights |

## Boundaries and controls

**Agent → computer: the gate.** Every tool call is allowed, carded or blocked by `packages/core/src/policy.ts`, which fails closed. Shell composition (`;`, `|`, `>`, `$(`) is never allowed; reads of secret files, environment dumps, piped installs, force-pushes and `sudo` are blocked; network, cloud, delete and install steps are always high-risk cards. CLI agents run in a throwaway worktree without gitignored files, and their diff returns as cards. Tests: `packages/core/test/policy.test.ts`, `agents.test.ts`.

**Computer → model: redaction.** The built-in agent's model traffic goes through a local hop (`packages/core/src/redact-proxy.ts`) that redacts the system prompt and every user-side block, including tool results that carry file contents and command output. Coach models are wrapped by `guardedModel`. The vault holds the project's `.env` values, Workbench's own keys and session, and learns passwords from connection URLs it sees. Test: `packages/core/test/no-secrets-in-model-requests.test.ts` (launch criterion).

**Window → main process.** The renderer runs sandboxed with context isolation and a strict CSP, has no Node, and never receives a key or token. IPC handlers check the sender. External links open only for `https` (sign-in only for `github.com`).

**App → server.** HTTPS only. The server never receives code, diffs, prompts or model output except as an opaque pass-through on the Pro credits endpoint, where it reads only `usage`. Session tokens are 256-bit random, stored as SHA-256 hashes. Licences are Ed25519-signed and verified offline with a public key built into the app; a forged or tampered licence is ignored (tests: `apps/server/test/server.test.ts`, `apps/desktop/test/account.test.ts`).

**Payments.** Card and UPI details stay on Razorpay's and Stripe's pages. Only webhooks change a plan; they are HMAC-verified with timing-safe comparison, Stripe's within a five-minute replay window, and each event id is applied once. Credits are granted once per paid period and do not stack.

**Updates and crash reports.** Updates download only with the developer's choice and are signature-checked by electron-updater. Crash reports are opt-in, scrubbed before they are written, and readable before they are sent; the server keeps them 90 days without an account link.

## Found and fixed in this review

1. **Rate limits could be bypassed** by sending a fake `X-Forwarded-For`: the server read its first entry. It now reads the entry the hosting proxy appends.
2. **Fast mode and web search were under-billed** on the credits endpoint. Fast mode and premium service tiers are now refused; web searches are charged per search.
3. **A stopped stream was not billed.** Usage read so far is now debited when the app stops reading.
4. **Sign-in polling had no limit per address.** Added.
5. **Double subscriptions** were possible by starting a second checkout while Pro renewed. Refused now.
6. **Account deletion could fail** on a subscription that never started (the provider refuses to cancel it). Only subscriptions that can still charge must cancel first.
7. **A secret typed in the task, not in `.env`, but present in a connection URL elsewhere** reached the model. The vault now learns passwords from connection URLs across the whole request before redacting.
8. **Workbench session tokens had no redaction shape.** Added (`workbench-session`).

## Known limits

- A secret with no recognisable shape that appears nowhere in `.env` or a connection URL cannot be detected. The developer can add it to `.env`.
- The credits endpoint checks the balance before a request, so one request can take the balance slightly below zero.
- Rate limits are per server instance, in memory.
- Agent CLIs other than the built-in one talk to their models directly; Workbench controls what they change (diff cards) and keeps gitignored files out of their worktree, but does not see their model traffic.
- The redaction hop listens on 127.0.0.1 and holds no credentials; another local process could relay through it only with its own key.

## For the external reviewer, in order

1. `packages/core/src/policy.ts` and `gate.ts`: can any tool call reach the machine without a card when it should have one?
2. `packages/core/src/redact-proxy.ts`, `secrets.ts`: any request shape that skips redaction?
3. `apps/desktop/src/main/main.ts`, `preload`: IPC exposure, navigation and window-open handling, CSP.
4. `apps/server/src/billing.ts`, `app.ts`: webhook verification, plan changes, deletion.
5. `apps/server/src/proxy.ts`: billing correctness and isolation between users.
6. `apps/desktop/scripts/package.mjs`, `.github/workflows/release.yml`: signing and update feed integrity.
