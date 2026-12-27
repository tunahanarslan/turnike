import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { type Db, type Tx, transaction } from "./db.ts";
import { canonical, type Json } from "./json.ts";
import { append } from "./log.ts";

export type Status = "waiting" | "approved" | "rejected" | "expired" | "used";

/** Asks as if it were an agent when the gateway itself needs an answer. No agent in the config can have this name. */
export const GATEWAY = "(turnike)";

export type Hold = {
  id: string;
  status: Status;
  agent: string;
  tool: string;
  /** Masked. The real arguments are never stored. */
  args: Json;
  argsHash: string;
  rules: string[];
  createdAt: Date;
  expiresAt: Date;
  decidedAt: Date | null;
  decidedBy: string | null;
  note: string | null;
  /** When a person is asked, for calls that go into the daily summary. */
  digestAt: Date | null;
};

type Row = {
  id: string;
  status: Status;
  agent: string;
  tool: string;
  args: string;
  args_hash: string;
  rules: string;
  created_at: Date;
  expires_at: Date;
  decided_at: Date | null;
  decided_by: string | null;
  note: string | null;
  digest_at: Date | null;
};

const fromRow = (row: Row): Hold => ({
  id: row.id,
  status: row.status,
  agent: row.agent,
  tool: row.tool,
  args: JSON.parse(row.args),
  argsHash: row.args_hash,
  rules: JSON.parse(row.rules),
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  decidedAt: row.decided_at,
  decidedBy: row.decided_by,
  note: row.note,
  digestAt: row.digest_at,
});

const about = (hold: Hold) => ({ call: hold.id, agent: hold.agent, tool: hold.tool, argsHash: hold.argsHash });

type NewHold = Pick<Hold, "agent" | "tool" | "args" | "argsHash" | "rules"> & { task?: string };
type Digest = { at: string; timeZone: string; maxWaitingPerAgent: number };
type Limits = { expireMinutes: number; maxWaitingPerAgent: number };

const DAY_SECONDS = 24 * 60 * 60;

/** The database counts the days, so that all gateways agree and the change to summer time is no special case. */
async function nextDigest(tx: Tx, { at, timeZone }: Digest): Promise<Date> {
  const { rows } = await tx.query<{ today: Date; tomorrow: Date; over: boolean }>(
    `SELECT today, tomorrow, today <= now() AS over FROM (
       SELECT (day + $2::time) AT TIME ZONE $1 AS today, (day + 1 + $2::time) AT TIME ZONE $1 AS tomorrow
         FROM (SELECT (now() AT TIME ZONE $1)::date AS day)) AS days`,
    [timeZone, at],
  );
  const { today, tomorrow, over } = rows[0] as { today: Date; tomorrow: Date; over: boolean };
  return over ? tomorrow : today;
}

/**
 * The hold that belongs to this exact call, or a new one. An agent that asks again with the same arguments must meet
 * its earlier question, also when that was on another gateway that no longer exists.
 */
export async function openHold(
  db: Db,
  key: string,
  call: NewHold,
  limits: Limits,
  digest?: Digest,
): Promise<Hold | "too many"> {
  return transaction(db, async (tx) => {
    // Two identical calls at the same moment must not create two questions.
    await tx.query("SELECT pg_advisory_xact_lock(4202, hashtext($1))", [call.agent]);
    await expireOld(tx, key);
    const { rows } = await tx.query<Row>(
      `SELECT * FROM holds
        WHERE agent = $1 AND tool = $2 AND args_hash = $3
          AND (status IN ('waiting', 'approved') OR (status IN ('rejected', 'expired') AND NOT told_agent))
        ORDER BY created_at DESC LIMIT 1`,
      [call.agent, call.tool, call.argsHash],
    );
    if (rows[0]) return fromRow(rows[0]);

    const waiting = await tx.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM holds WHERE agent = $1 AND status = 'waiting' AND (digest_at IS NOT NULL) = $2",
      [call.agent, digest !== undefined],
    );
    if ((waiting.rows[0]?.n ?? 0) >= (digest ?? limits).maxWaitingPerAgent) return "too many";
    const digestAt = digest ? await nextDigest(tx, digest) : null;

    const created = await tx.query<Row>(
      // A summary that nobody answered before the next one comes is a no.
      `INSERT INTO holds (id, status, agent, tool, args, args_hash, rules, expires_at, digest_at)
       VALUES ($1, 'waiting', $2, $3, $4, $5, $6,
               coalesce($8::timestamptz, now()) + make_interval(secs => $7), $8) RETURNING *`,
      [
        randomUUID(),
        call.agent,
        call.tool,
        canonical(call.args),
        call.argsHash,
        JSON.stringify(call.rules),
        digest ? DAY_SECONDS : limits.expireMinutes * 60,
        digestAt,
      ],
    );
    const hold = fromRow(created.rows[0] as Row);
    await append(tx, key, {
      event: "held",
      ...about(hold),
      ...(call.task && { task: call.task }),
      args: hold.args,
      rules: hold.rules,
      ...(digestAt && { detail: `for the summary at ${digestAt.toISOString()}` }),
    });
    return hold;
  });
}

/** Waits until somebody has decided, the time is over, or the agent has gone. */
export async function waitForAnswer(db: Db, key: string, id: string, ms: number, signal: AbortSignal): Promise<Hold> {
  const end = Date.now() + ms;
  for (;;) {
    const { rows } = await db.query<Row & { late: boolean }>(
      "SELECT *, (status = 'waiting' AND expires_at <= now()) AS late FROM holds WHERE id = $1",
      [id],
    );
    const row = rows[0] as Row & { late: boolean };
    if (row.late) await transaction(db, (tx) => expireOld(tx, key));
    else if (row.status !== "waiting" || Date.now() >= end || signal.aborted) return fromRow(row);
    if (!row.late) await sleep(Math.min(500, Math.max(end - Date.now(), 0)));
  }
}

export type Answer = "done" | "not waiting" | "other arguments";

/** A person decides. `seenHash` is the fingerprint of the arguments that were on their screen. */
export async function answerHold(
  db: Db,
  key: string,
  answer: { id: string; approve: boolean; seenHash: string; by: string; note: string },
  approvalMinutes: number,
): Promise<Answer> {
  return transaction(db, async (tx) => {
    const { rows } = await tx.query<Row>("SELECT * FROM holds WHERE id = $1 FOR UPDATE", [answer.id]);
    if (rows[0] && rows[0].args_hash !== answer.seenHash) return "other arguments";
    // The condition on the status makes the first answer count when two people click at the same moment.
    const updated = await tx.query<Row>(
      `UPDATE holds SET status = $2, decided_at = now(), decided_by = $3, note = $4,
                        usable_until = CASE WHEN $2 = 'approved'
                          THEN now() + make_interval(secs => CASE WHEN digest_at IS NULL THEN $5::float ELSE $6::float END) END
        WHERE id = $1 AND status = 'waiting' AND expires_at > now() RETURNING *`,
      [
        answer.id,
        answer.approve ? "approved" : "rejected",
        answer.by,
        answer.note || null,
        approvalMinutes * 60,
        DAY_SECONDS,
      ],
    );
    if (!updated.rows[0]) return "not waiting";
    const hold = fromRow(updated.rows[0]);
    await append(tx, key, {
      event: answer.approve ? "approved" : "rejected",
      ...about(hold),
      by: answer.by,
      ...(answer.note && { detail: answer.note }),
    });
    if (answer.approve && hold.agent === GATEWAY) {
      // No agent comes back for this one, so the answer takes effect here.
      await tx.query(
        "UPDATE tool_definitions SET accepted_by = $3, accepted_at = now() WHERE tool = $1 AND hash = $2",
        [hold.tool, hold.argsHash, answer.by],
      );
      await tx.query("UPDATE holds SET status = 'used', told_agent = true WHERE id = $1", [hold.id]);
    }
    return "done";
  });
}

/**
 * Uses up an approval, right before the call is forwarded. True for exactly one caller, on whichever gateway.
 * If this process dies after this point, the call is not tried again: doing it twice would be worse than not at all.
 * `pay` counts the call in the same transaction. When it throws, the approval stays unused.
 */
export async function useApproval(
  db: Db,
  key: string,
  id: string,
  { task, pay }: { task?: string | undefined; pay?: (tx: Tx) => Promise<void> } = {},
): Promise<boolean> {
  return transaction(db, async (tx) => {
    const { rows } = await tx.query<Row>(
      `UPDATE holds SET status = 'used', told_agent = true
        WHERE id = $1 AND status = 'approved' AND usable_until > now() RETURNING *`,
      [id],
    );
    if (!rows[0]) return false;
    const hold = fromRow(rows[0]);
    await pay?.(tx);
    await append(tx, key, { event: "released", ...about(hold), ...(task && { task }), by: hold.decidedBy ?? "" });
    return true;
  });
}

/** The agent has heard this answer. The same call later is a new question. */
export async function markTold(db: Db, id: string): Promise<void> {
  await db.query("UPDATE holds SET told_agent = true WHERE id = $1", [id]);
}

/** Silence is a no. Runs before every lookup and every few seconds, so it does not depend on one timer. */
export async function expireOld(tx: Tx, key: string): Promise<number> {
  const { rows } = await tx.query<Row & { was_approved: boolean }>(
    `UPDATE holds SET status = 'expired'
      WHERE id IN (
        SELECT id FROM holds
         WHERE (status = 'waiting' AND expires_at <= now()) OR (status = 'approved' AND usable_until <= now())
         FOR UPDATE SKIP LOCKED)
      RETURNING *, decided_at IS NOT NULL AS was_approved`,
  );
  for (const row of rows) {
    await append(tx, key, {
      event: "expired",
      ...about(fromRow(row)),
      detail: row.was_approved ? "approved, but the agent did not come back for it" : "nobody answered in time",
    });
  }
  return rows.length;
}

const LISTS = {
  waiting:
    "SELECT * FROM holds WHERE status = 'waiting' AND expires_at > now() AND digest_at IS NULL ORDER BY created_at LIMIT 200",
  digest: `SELECT * FROM holds WHERE status = 'waiting' AND expires_at > now() AND digest_at IS NOT NULL
            ORDER BY digest_at, agent, tool, created_at LIMIT 500`,
  answered: "SELECT * FROM holds WHERE status <> 'waiting' ORDER BY coalesce(decided_at, expires_at) DESC LIMIT 30",
};

export async function listHolds(db: Db, which: keyof typeof LISTS): Promise<Hold[]> {
  const { rows } = await db.query<Row>(LISTS[which]);
  return rows.map(fromRow);
}

export async function countWaiting(db: Db): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM holds WHERE status = 'waiting' AND expires_at > now()",
  );
  return rows[0]?.n ?? 0;
}
