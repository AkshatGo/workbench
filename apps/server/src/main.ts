import { serve } from "@hono/node-server";
import { generateLicenceKeys } from "@workbench/core/licence";
import { createApp, housekeeping } from "./app.ts";
import { configFromEnv } from "./config.ts";
import { migrate, pgliteDb, postgresDb } from "./db.ts";

// `npm run dev -w @workbench/server`: no database or keys needed; an in-memory Postgres and a throwaway licence key.
if (process.env.WB_DEV) {
  process.env.WB_LICENCE_PRIVATE_KEY ??= generateLicenceKeys().privateKey;
  process.env.WB_GITHUB_CLIENT_ID ??= "dev-client-id";
}

const cfg = configFromEnv();
const db = process.env.DATABASE_URL ? await postgresDb(process.env.DATABASE_URL) : await pgliteDb(process.env.WB_PGLITE_DIR);
const applied = await migrate(db);
if (applied.length) console.log(`migrations applied: ${applied.join(", ")}`);
await housekeeping(db);
setInterval(() => void housekeeping(db).catch(() => console.error("housekeeping failed")), 24 * 3600_000).unref();

const port = Number(process.env.PORT ?? 8787);
serve({ fetch: createApp({ db, cfg }).fetch, port }, () => {
  console.log(`workbench server on :${port} (payments: ${cfg.razorpay ? "razorpay " : ""}${cfg.stripe ? "stripe" : ""}${!cfg.razorpay && !cfg.stripe ? "none" : ""}; credits: ${cfg.anthropic ? "on" : "off"})`);
});
