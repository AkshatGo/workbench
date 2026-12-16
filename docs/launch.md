# Launch checklist

The plan's launch criteria, and where each one stands.

| Criterion | Status | Evidence or what is left |
| --- | --- | --- |
| Every problem row meets its beta target | Needs the beta | Measured with 30 to 50 beta developers, a third on Windows |
| Installs, updates and runs on Windows 11, macOS and Ubuntu without a terminal | Built; needs signing | Installers from `release.yml`; toolchain fixes run through cards. Needs an Apple Developer ID and a Windows signing option, and testing on real machines |
| No secret ever appears in a model request | Done | `packages/core/test/no-secrets-in-model-requests.test.ts` runs in CI on all three systems |
| Every agent action is a card or a logged, reversible checkpoint | Done | Gate and policy tests; every session is a commit with undo |
| External security review passed, no open critical issues | Ready for review | `docs/security/review.md` lists the internal review and where to start |
| A project made in Workbench builds and deploys with Workbench uninstalled | Done by design | Projects are plain git repos with no Workbench runtime; Ship deploys from your own accounts |
| Day-30 retention of beta users at or above 25% | Needs the beta | |

Also before a public launch: fill in the operator details in `docs/legal/*.md` and have a lawyer review them; deploy the server (`docs/server.md`); create the Razorpay plan and Stripe price at the price set from beta interviews; make the releases repository public; set the support address.
