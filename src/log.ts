import type { Db, Tx } from "./db.ts";
import { canonical, fingerprint, type Json } from "./json.ts";

export type Event =
  | "allowed" // a rule allowed the call, it is about to be forwarded
  | "blocked" // a rule blocked the call
  | "held" // the call waits for a person
  | "approved" // a person approved it
  | "rejected" // a person rejected it
  | "expired" // nobody answered in time, or an approved call was not picked up
  | "released" // the agent came back for an approved call, it is about to be forwarded
  | "finished" // the server answered
  | "failed"; // the server did not answer properly. It may or may not have done the work

export type NewEntry = {
  event: Event;
  /** The same for every entry of one call. */
  call: string;
  agent: string;
  tool: string;
  /** What the agent program calls its task, if it says so. */
  task?: string;
  args?: Json;
  argsHash?: string;
  rules?: string[];
  /** The person who decided. */
  by?: string;
  detail?: string;
  /** What the check of the answer found, with the text itself, masked. */
  found?: string[];
};

export type Entry = NewEntry & { seq: number; at: string };

/** The first row has no row before it. */
const START = "0".repeat(64);
const LOCK = 4200;

const link = (key: string, previous: string, entry: string) => fingerprint(key, "log", `${previous}\n${entry}`);

/**
 * Adds one entry in the transaction of the caller. So a call is never approved without an entry about it,
 * and there is never an entry about something that was rolled back.
 */
export async function append(tx: Tx, key: string, entry: NewEntry): Promise<void> {
  // All gateways write to one chain. The lock lasts until the transaction ends.
  await tx.query("SELECT pg_advisory_xact_lock($1)", [LOCK]);
  const { rows } = await tx.query<{ seq: string; hash: string; at: Date }>(
    `SELECT l.seq, l.hash, clock_timestamp() AS at
       FROM (SELECT 1) AS one LEFT JOIN (SELECT seq, hash FROM log ORDER BY seq DESC LIMIT 1) AS l ON true`,
  );
  const last = rows[0];
  const seq = Number(last?.seq ?? 0) + 1;
  const text = canonical(JSON.parse(JSON.stringify({ seq, at: last?.at, ...entry })));
  await tx.query("INSERT INTO log (seq, entry, hash) VALUES ($1, $2, $3)", [
    seq,
    text,
    link(key, last?.hash ?? START, text),
  ]);
}

export type Head = { seq: number; hash: string };
export type Check =
  { ok: true; entries: number; head: Head | null } | { ok: false; entries: number; seq: number; problem: string };

/**
 * Reads the whole log and computes every hash again. `known` is a head that was written down earlier, somewhere
 * else. Without it, nobody can see that entries at the end were removed: the shorter chain is still correct.
 */
export async function verify(db: Db, key: string, known?: Head): Promise<Check> {
  let previous = START;
  let seq = 0;
  let knownSeen = known === undefined;
  for (;;) {
    const { rows } = await db.query<{ seq: string; entry: string; hash: string }>(
      "SELECT seq, entry, hash FROM log WHERE seq > $1 ORDER BY seq LIMIT 1000",
      [seq],
    );
    if (rows.length === 0) break;
    for (const row of rows) {
      const found = Number(row.seq);
      const broken = (problem: string): Check => ({ ok: false, entries: seq, seq: seq + 1, problem });
      if (found !== seq + 1) return broken(`entry ${seq + 1} is missing`);
      if (row.hash !== link(key, previous, row.entry)) return broken(`entry ${found} was changed after it was written`);
      if (known && found === known.seq) {
        if (row.hash !== known.hash) return broken(`entry ${found} is not the one that was written down`);
        knownSeen = true;
      }
      previous = row.hash;
      seq = found;
    }
  }
  if (!knownSeen) {
    return {
      ok: false,
      entries: seq,
      seq: seq + 1,
      problem: `entries after ${seq} were removed, there were at least ${known?.seq}`,
    };
  }
  return { ok: true, entries: seq, head: seq === 0 ? null : { seq, hash: previous } };
}

export async function head(db: Db): Promise<Head | null> {
  const { rows } = await db.query<{ seq: string; hash: string }>("SELECT seq, hash FROM log ORDER BY seq DESC LIMIT 1");
  return rows[0] ? { seq: Number(rows[0].seq), hash: rows[0].hash } : null;
}

/** The newest entries first. */
export async function recent(db: Db, options: { before?: number; limit?: number; search?: string }): Promise<Entry[]> {
  const { rows } = await db.query<{ entry: string }>(
    `SELECT entry FROM log
      WHERE ($1::bigint IS NULL OR seq < $1) AND ($2::text IS NULL OR strpos(lower(entry), lower($2)) > 0)
      ORDER BY seq DESC LIMIT $3`,
    [options.before ?? null, options.search || null, Math.min(options.limit ?? 50, 200)],
  );
  return rows.map((row) => JSON.parse(row.entry) as Entry);
}
