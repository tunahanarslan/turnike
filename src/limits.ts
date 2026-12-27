import type { Db, Tx } from "./db.ts";

/**
 * Counts one use of a rule for today (UTC). False when the limit was already reached.
 * The database counts, so the limit holds for all gateways together.
 */
export async function countUse(tx: Tx, agent: string, rule: string, perDay: number): Promise<boolean> {
  const { rowCount } = await tx.query(
    `INSERT INTO daily_use (day, agent, rule, used) VALUES ((now() AT TIME ZONE 'UTC')::date, $1, $2, 1)
     ON CONFLICT (day, agent, rule) DO UPDATE SET used = daily_use.used + 1 WHERE daily_use.used < $3`,
    [agent, rule, perDay],
  );
  return rowCount === 1;
}

export type Limit = { calls?: number | undefined; cost?: number | undefined };
export type Spending = {
  agent: string;
  /** What the agent program calls its task. Without it, everything the agent does on one day is one task. */
  task: string | undefined;
  /** The estimated cost of this call. The unit is whatever the prices in the config are in. */
  price: number;
  limits: { task?: Limit | undefined; day?: Limit | undefined };
};

/** Thrown inside the transaction that wanted to forward a call, so that nothing of it stays. */
export class LimitReached extends Error {}

const TODAY = "to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD')";

function scopes({ task, limits }: Spending) {
  return [
    { what: "task", limit: limits.task, name: task === undefined ? "no task, " : `task ${task}`, daily: !task },
    { what: "day", limit: limits.day, name: "day ", daily: true },
  ].flatMap(({ limit, ...rest }) => (limit ? [{ ...rest, limit }] : []));
}

const reached = (what: string, { calls, cost }: Limit) =>
  new LimitReached(
    `the limit of this ${what} is reached (${[
      calls !== undefined && `${calls} calls`,
      cost !== undefined && `estimated cost ${cost}`,
    ]
      .filter(Boolean)
      .join(", ")})`,
  );

/**
 * Counts one call for its task and for the day, or throws when it would go over a limit. The question and the counting
 * are one statement, and the database locks the row. So calls that arrive together cannot both take the last place.
 */
export async function spend(tx: Tx, spending: Spending): Promise<void> {
  for (const { what, limit, name, daily } of scopes(spending)) {
    const { rowCount } = await tx.query(
      `INSERT INTO spending AS s (agent, scope, calls, cost)
       SELECT $1, $2 || CASE WHEN $3 THEN ${TODAY} ELSE '' END, 1, $4::numeric
        WHERE $6::numeric IS NULL OR $4::numeric <= $6::numeric
       ON CONFLICT (agent, scope) DO UPDATE
          SET calls = s.calls + 1, cost = s.cost + excluded.cost, last_at = now()
        WHERE ($5::int IS NULL OR s.calls + 1 <= $5) AND ($6::numeric IS NULL OR s.cost + excluded.cost <= $6)`,
      [spending.agent, name, daily, spending.price, limit.calls ?? null, limit.cost ?? null],
    );
    if (rowCount !== 1) throw reached(what, limit);
  }
}

/** The same question without counting. Nobody should be asked about a call that could not be made anyway. */
export async function checkSpending(db: Db, spending: Spending): Promise<void> {
  for (const { what, limit, name, daily } of scopes(spending)) {
    const { rows } = await db.query<{ over: boolean }>(
      `SELECT coalesce(max(calls), 0) + 1 > $5::int OR coalesce(max(cost), 0) + $4::numeric > $6::numeric AS over
         FROM spending WHERE agent = $1 AND scope = $2 || CASE WHEN $3 THEN ${TODAY} ELSE '' END`,
      [spending.agent, name, daily, spending.price, limit.calls ?? null, limit.cost ?? null],
    );
    if (rows[0]?.over) throw reached(what, limit);
  }
}

/** Agents choose the names of their tasks, so the table must not grow for ever. */
export const forgetOldTasks = (db: Db) => db.query("DELETE FROM spending WHERE last_at < now() - interval '30 days'");
