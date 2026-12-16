# Ship

Connect GitHub, Neon, Vercel or Render in **Ship** (tokens go to your OS keychain). Workbench proposes the cloud steps your project needs: a private repo, a Postgres database, an auth secret, a Vercel project or a Render service with your env synced. Each one is a high-risk card listing what it creates, the env names it sets, the cost and how to undo it. Values are written only to `.env.local` and the host, never shown on a card.

**Ship check** looks for committed secrets, unpushed work, env missing on the host, a stale `.env.example`, a broken install, debug leftovers, design lint, free-tier usage and your own tests and build. **Deploy** runs the check, then pushes and deploys after one card.

**Design lint** flags the generated-app look (indigo gradients, Inter-only type, placeholder copy, missing alt text, low contrast). Three starter themes give you a palette and type in one undoable step.
