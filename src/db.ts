import { readFileSync } from "node:fs";
import pg from "pg";

export type Db = pg.Pool;
export type Tx = pg.PoolClient;

export function openDb(connectionString: string): Db {
  const db = new pg.Pool({
    connectionString,
    max: 20,
    connectionTimeoutMillis: 5_000,
    // A statement that hangs must not keep an agent waiting for ever.
    statement_timeout: 10_000,
  });
  // Without a listener, a lost idle connection would stop the whole process.
  db.on("error", (error) => console.error(JSON.stringify({ level: "error", message: `database: ${error.message}` })));
  return db;
}

/** Everything inside happens, or nothing does. */
export async function transaction<T>(db: Db, work: (tx: Tx) => Promise<T>): Promise<T> {
  const tx = await db.connect();
  try {
    await tx.query("BEGIN");
    const result = await work(tx);
    await tx.query("COMMIT");
    return result;
  } catch (error) {
    await tx.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    tx.release();
  }
}

/** Any number of gateways may start at the same time, so only one of them creates the tables. */
export async function migrate(db: Db): Promise<void> {
  const schema = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");
  await transaction(db, async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(4201)");
    await tx.query(schema);
  });
}
