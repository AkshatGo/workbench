# Workbench server

The only server Workbench runs: accounts, licences, payments, Pro credits, Recap sync and opt-in crash intake. It never stores code. The app works fully without it; a build made without `WB_SERVER_URL` simply has no Account section.

## Run it locally

```bash
npm run dev -w @workbench/server     # in-process Postgres, throwaway keys, http://localhost:8787
WB_SERVER_URL=http://localhost:8787 WB_LICENCE_PUBLIC_KEY="<from the dev log or npm run keys>" npx electron apps/desktop
```

## Deploy

1. **Database**: a Postgres database (Neon's free tier is enough to start). Set `DATABASE_URL`. Migrations run on start.
2. **Licence keys**: `npm run keys -w @workbench/server`. The private key goes to the server as `WB_LICENCE_PRIVATE_KEY`; the public key goes to the release workflow as the repository variable `WB_LICENCE_PUBLIC_KEY`. Rotating the pair needs a new app release.
3. **GitHub sign-in**: create a GitHub OAuth app, tick *Enable Device Flow*, and set `WB_GITHUB_CLIENT_ID`. No client secret is used.
4. **Pro credits**: `ANTHROPIC_API_KEY` (a key in its own workspace with a spend limit) and `WB_PRO_CREDIT_USD`.
5. **Razorpay (INR)**: create a monthly plan; set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_PLAN_ID`; add a webhook to `https://<server>/webhooks/razorpay` for the `subscription.*` events and set its secret as `RAZORPAY_WEBHOOK_SECRET`.
6. **Stripe (USD)**: create a recurring price; set `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`; add a webhook to `https://<server>/webhooks/stripe` for `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted` and `invoice.paid`, and set `STRIPE_WEBHOOK_SECRET`.
7. **Host**: `render.yaml` deploys the Docker image on Render; any Docker host works (`docker build -f apps/server/Dockerfile .`). Set `WB_PUBLIC_URL` to the public address, then set the repository variable `WB_SERVER_URL` to the same value so releases point at it.

All variables are listed in `apps/server/.env.example`.

## Endpoints

| Path | Auth | Purpose |
| --- | --- | --- |
| `POST /auth/device/start`, `/auth/device/poll` | none (rate limited) | GitHub device sign-in; requires the current consent version |
| `GET /me` | session | Plan, credits, a fresh licence |
| `POST /auth/logout` | session | End this session |
| `POST /billing/checkout`, `/billing/cancel` | session | Hosted payment page; stop renewal |
| `GET /me/export`, `DELETE /me` | session | DPDP access and erasure |
| `GET`/`PUT /sync/ledger` | session (PUT: Pro) | Recap concept ledger |
| `POST /v1/messages`, `/v1/messages/count_tokens` | session as `x-api-key`, Pro | Anthropic-compatible, metered |
| `POST /webhooks/razorpay`, `/webhooks/stripe` | HMAC signature | Plan changes and credit grants |
| `POST /crash` | none (rate limited) | Opt-in scrubbed crash reports |
| `GET /health` | none | Health check |
