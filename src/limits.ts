import type { Tx } from "./db.ts";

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
