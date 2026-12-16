# Working on Workbench

- Monorepo with npm workspaces: `packages/core`, `packages/map`, `apps/cli`, `apps/desktop`. Core, map and CLI run as TypeScript via tsx; the desktop app builds with `npm run build -w @workbench/desktop` (Vite + esbuild).
- Desktop: all logic lives in `apps/desktop/src/main/service.ts` (plain Node, tested); `main.ts` only wires IPC. The renderer never gets Node or keys. Keep `contextIsolation`, `sandbox` and the CSP as they are.
- Before committing: `npm run typecheck && npm test`. Every behaviour change needs a test; the permission gate and secret redaction are security-critical, so add cases to `packages/core/test/policy.test.ts` / `secrets.test.ts` for any rule you touch.
- Policy must fail closed. Never add an allow rule for shell composition (`;`, `|`, `>`, `$(`).
- The product judges every decision from the developer's seat: speed, control, understanding. Copy in the CLI and cards is plain, short and specific.
- Visual language (desktop app and CLI): technical drawing, thin rules, mono labels. Colour only with meaning: vermilion = agent proposes, teal = yours/accepted, amber = warning, red = failure. No indigo, no gradients.
