# Working on Workbench

- Monorepo with npm workspaces: `packages/core`, `packages/map`, `packages/cleanup`, `packages/infra`, `packages/coach`, `apps/cli`, `apps/desktop`. A new workspace needs a plain `npm install` before `npm i -w` adds its dependencies. Core, map and CLI run as TypeScript via tsx; the desktop app builds with `npm run build -w @workbench/desktop` (Vite + esbuild).
- Desktop: all logic lives in `apps/desktop/src/main/service.ts` (plain Node, tested); `main.ts` only wires IPC. The renderer never gets Node or keys. Keep `contextIsolation`, `sandbox` and the CSP as they are.
- Before committing: `npm run typecheck && npm test`. Every behaviour change needs a test; the permission gate and secret redaction are security-critical, so add cases to `packages/core/test/policy.test.ts` / `secrets.test.ts` for any rule you touch.
- Cleanup must never change the developer's tree unless the project's checks pass on the quarantine branch, and every fix must verify the text it removes. Renderer code may import only `@workbench/cleanup/labels` (no Node code).
- Infra: every `Provision` and `Deploy` is a high-risk card in every mode. Secret values never go on a card, in state, in the UI or in logs: only names. Provider tests use an injected fake `fetch`, never the network.
- Policy must fail closed. Never add an allow rule for shell composition (`;`, `|`, `>`, `$(`).
- The product judges every decision from the developer's seat: speed, control, understanding. Copy in the CLI and cards is plain, short and specific.
- Visual language (desktop app and CLI): technical drawing, thin rules, mono labels. Colour only with meaning: vermilion = agent proposes, teal = yours/accepted, amber = warning, red = failure. No indigo, no gradients.
- Coach (Idea Room, Recap, Sprint): every flow must work without a model. Code and diffs sent to a model go through `SecretVault` redaction first. The Recap answer key stays in the main process until the developer answers. Renderer code may import only `@workbench/coach/types`. Tests use `scriptedModel`, never the live API.
