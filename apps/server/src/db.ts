import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The one thing the server needs from a database. Postgres in production, PGlite in tests and local dev. */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Runs fn inside a transaction; everything it does commits or none of it does. */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const MIGRATIONS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../migrations");

/** Applies each migrations/*.sql once, in name order. */
export async function migrate(db: Db): Promise<string[]> {
  await db.query("create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())");
  const done = new Set((await db.query<{ name: string }>("select name from schema_migrations")).map((r) => r.name));
  const applied: string[] = [];
  for (const f of readdirSync(MIGRATIONS).filter((n) => n.endsWith(".sql")).sort()) {
    if (done.has(f)) continue;
    const sql = readFileSync(path.join(MIGRATIONS, f), "utf8");
    await db.tx(async (t) => {
      for (const stmt of splitSql(sql)) await t.query(stmt);
      await t.query("insert into schema_migrations (name) values ($1)", [f]);
    });
    applied.push(f);
  }
  return applied;
}

function splitSql(sql: string): string[] {
  return sql
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n")
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function postgresDb(url: string): Promise<Db> {
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString: url, max: 10, ssl: /sslmode=disable|localhost|127\.0\.0\.1/.test(url) ? undefined : { rejectUnauthorized: true } });
  const wrap = (c: { query: (s: string, p?: unknown[]) => Promise<{ rows: unknown[] }> }): Omit<Db, "tx" | "close"> => ({
    async query<T>(sql: string, params: unknown[] = []) {
      return (await c.query(sql, params)).rows as T[];
    },
  });
  return {
    ...wrap(pool),
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const inner: Db = { ...wrap(client), tx: (f) => f(inner), close: async () => {} };
        const out = await fn(inner);
        await client.query("commit");
        return out;
      } catch (e) {
        await client.query("rollback");
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

/** In-process Postgres (PGlite): tests, and `npm run dev` without a database. */
export async function pgliteDb(dataDir?: string): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = new PGlite(dataDir);
  let chain: Promise<unknown> = Promise.resolve();
  // PGlite is single-connection: serialise transactions so they do not interleave.
  const query = async <T>(sql: string, params: unknown[] = []) => (await pg.query(sql, params)).rows as T[];
  const db: Db = {
    query,
    async tx(fn) {
      const run = chain.then(() => pg.transaction(async (t) => {
        const inner: Db = { query: async <T>(s: string, p: unknown[] = []) => (await t.query(s, p)).rows as T[], tx: (f) => f(inner), close: async () => {} };
        return fn(inner);
      }));
      chain = run.catch(() => {});
      return run;
    },
    close: () => pg.close(),
  };
  return db;
}
