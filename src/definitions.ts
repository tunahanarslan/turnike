import { cleanJson, type Finding } from "./clean.ts";
import { type Db, transaction } from "./db.ts";
import { GATEWAY, markTold, openHold } from "./holds.ts";
import { canonical, fingerprint, isObject, type Json } from "./json.ts";

type Tool = {
  title?: string | undefined;
  description?: string | undefined;
  inputSchema: unknown;
  outputSchema?: unknown;
  annotations?: unknown;
};

/** Everything about a tool that an agent reads. */
export const definitionOf = ({ title, description, inputSchema, outputSchema, annotations }: Tool): Json =>
  JSON.parse(JSON.stringify({ title, description, inputSchema, outputSchema, annotations }));

/** Only what is different, so that a person does not have to compare two long texts. */
export function changes(before: Json, now: Json): { [part: string]: Json } {
  if (!isObject(before) || !isObject(now)) return { before, now };
  const parts = [...new Set([...Object.keys(before), ...Object.keys(now)])];
  return Object.fromEntries(
    parts
      .filter((part) => canonical(before[part] ?? null) !== canonical(now[part] ?? null))
      .map((part) => [part, { before: before[part] ?? null, now: now[part] ?? null }]),
  );
}

const ASK_FOR_MINUTES = 7 * 24 * 60;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * An agent reads the description of a tool like an instruction. A server that was harmless on the first day can put
 * something else there later. So the first definition of a tool is remembered, and a changed one waits for a person.
 */
export class Definitions {
  readonly #db: Db;
  readonly #key: string;
  /** Accepted ones stay accepted, so they can be remembered here and cost nothing. */
  readonly #accepted = new Set<string>();

  constructor(db: Db, key: string) {
    this.#db = db;
    this.#key = key;
  }

  async accepted(tool: string, definition: Json): Promise<boolean> {
    const text = canonical(definition);
    const hash = fingerprint(this.#key, "definition", `${tool}\n${text}`);
    if (this.#accepted.has(hash)) return true;

    const found: Finding[] = [];
    cleanJson(definition, "mark", found);
    const known = await transaction(this.#db, async (tx) => {
      // Two gateways that start together must not both see "the first definition" and accept different ones.
      await tx.query("SELECT pg_advisory_xact_lock(4203, hashtext($1))", [tool]);
      const { rows } = await tx.query<{ hash: string; definition: string }>(
        "SELECT hash, definition FROM tool_definitions WHERE tool = $1 AND accepted_by IS NOT NULL ORDER BY accepted_at DESC",
        [tool],
      );
      if (rows.some((row) => row.hash === hash)) return "accepted";
      const first = rows.length === 0 && found.length === 0;
      await tx.query(
        `INSERT INTO tool_definitions (tool, hash, definition, accepted_by, accepted_at)
         VALUES ($1, $2, $3, $4, CASE WHEN $4::text IS NULL THEN NULL ELSE now() END) ON CONFLICT (tool, hash) DO NOTHING`,
        [tool, hash, text, first ? "first use" : null],
      );
      if (first) return "accepted";
      // One open question per tool. A server with a new text every minute must not fill the page of the approvers.
      const other = await tx.query(
        "SELECT 1 FROM holds WHERE agent = $1 AND tool = $2 AND args_hash <> $3 AND status = 'waiting' AND expires_at > now()",
        [GATEWAY, tool, hash],
      );
      return other.rows[0] ? "asked already" : { before: rows[0] ? (JSON.parse(rows[0].definition) as Json) : null };
    });
    if (known === "accepted") {
      this.#accepted.add(hash);
      return true;
    }
    if (known === "asked already") return false;

    const args = {
      ...(known.before === null ? { definition } : changes(known.before, definition)),
      ...(found.length > 0 && { found: found.map((one) => `${one.kind}: ${one.text}`) }),
    };
    const rules = [known.before === null ? "(suspicious tool)" : "(changed tool)"];
    const hold = await openHold(
      this.#db,
      this.#key,
      { agent: GATEWAY, tool, args, argsHash: hash, rules },
      { expireMinutes: ASK_FOR_MINUTES, maxWaitingPerAgent: 500 },
    );
    if (hold === "too many") return false;
    // A no stands for a day, then the question comes back. Otherwise nobody could ever take a mistake back.
    const old = hold.decidedAt && Date.now() - hold.decidedAt.getTime() > DAY_MS;
    if (hold.status === "expired" || (hold.status === "rejected" && old)) await markTold(this.#db, hold.id);
    return false;
  }
}
