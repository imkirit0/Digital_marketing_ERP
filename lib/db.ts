import { SCHEMA } from "../db/schema";
import { seed } from "../db/seed";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = any;
export type Q = <T = Row>(sql: string, params?: unknown[]) => Promise<T[]>;
export type Db = { q: Q; tx: <T>(fn: (q: Q) => Promise<T>) => Promise<T> };

const DATE_OID = 1082; // keep DATE as 'YYYY-MM-DD'; a JS Date would shift it across time zones

/** Real PostgreSQL either way: a server when DATABASE_URL is set, otherwise embedded PGlite in `dir`. */
export async function openDb(url: string | undefined, dir: string): Promise<Db> {
  let db: Db;
  let exec: (sql: string) => Promise<unknown>;
  if (url) {
    const { Pool, types } = (await import("pg")).default;
    types.setTypeParser(DATE_OID, (v: string) => v);
    const pool = new Pool({ connectionString: url });
    pool.on("error", (e) => console.error("Idle database connection failed", e));
    db = {
      q: async (s, p) => (await pool.query(s, p as unknown[])).rows,
      tx: async (fn) => {
        const c = await pool.connect();
        try {
          await c.query("BEGIN");
          const out = await fn(async (s, p) => (await c.query(s, p as unknown[])).rows);
          await c.query("COMMIT");
          return out;
        } catch (e) {
          await c.query("ROLLBACK");
          throw e;
        } finally {
          c.release();
        }
      },
    };
    // Two servers booting together must not both create the schema.
    exec = (s) => pool.query(`BEGIN; SELECT pg_advisory_xact_lock(7241); ${s}; COMMIT;`);
  } else {
    const { PGlite } = await import("@electric-sql/pglite");
    if (!dir.startsWith("memory:")) (await import("node:fs")).mkdirSync(dir, { recursive: true });
    const lite = await PGlite.create(dir, { parsers: { [DATE_OID]: (v: string) => v } });
    db = {
      q: async (s, p) => (await lite.query(s, p as unknown[])).rows as Row[],
      tx: (fn) => lite.transaction((t) => fn(async (s, p) => (await t.query(s, p as unknown[])).rows as Row[])),
    };
    exec = (s) => lite.exec(s);
  }
  await exec(SCHEMA);
  await seed(db);
  return db;
}

const g = globalThis as unknown as { __db?: Promise<Db> };
export const getDb = () =>
  (g.__db ??= openDb(process.env.DATABASE_URL, "./.data/pg").catch((e) => {
    g.__db = undefined; // let the next request retry
    throw e;
  }));
export const q: Q = async (s, p) => (await getDb()).q(s, p);
