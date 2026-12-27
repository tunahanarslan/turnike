import type { Config } from "./config.ts";
import { type Db, transaction } from "./db.ts";
import { GATEWAY } from "./holds.ts";
import type { Reason } from "./rules.ts";

// Tells the people that something waits, through one web address. Slack, Mattermost and others accept this format.
// The message never has the arguments of a call, because a chat keeps what it gets.

type Notify = NonNullable<Config["notify"]>;
type Waiting = { id: string; agent: string; tool: string; rules: string; collected: boolean };

const TEXTS = {
  en: {
    one: (agent: string, tool: string, server: string) => `${agent} waits for you: ${tool} on ${server}.`,
    tool: (tool: string, server: string) => `The description of ${tool} on ${server} needs a look. The tool is off.`,
    summary: (n: number) => `Daily summary: ${n} ${n === 1 ? "call waits" : "calls wait"} for you.`,
    line: (n: number, agent: string, tool: string, server: string) => `${n} × ${agent}, ${tool} on ${server}`,
    more: (n: number) => `and ${n} other kinds of calls`,
  },
  tr: {
    one: (agent: string, tool: string, server: string) => `${agent} seni bekliyor: ${server} üzerinde ${tool}.`,
    tool: (tool: string, server: string) => `${server} üzerindeki ${tool} aracının açıklamasına bak. Araç kapalı.`,
    summary: (n: number) => `Günlük özet: ${n} çağrı seni bekliyor.`,
    line: (n: number, agent: string, tool: string, server: string) => `${n} × ${agent}, ${server} üzerinde ${tool}`,
    more: (n: number) => `ve ${n} başka tür çağrı`,
  },
};
const MAX_LINES = 20;

export function messages(
  waiting: Waiting[],
  language: "en" | "tr",
  page: string,
  reasonOf: (rule: string) => Reason | null,
): { text: string; ids: string[] }[] {
  const t = TEXTS[language];
  // The name of a tool comes from its server, and chats read things like <!channel> as a command.
  const parts = (tool: string): [string, string] => {
    const [server = "", ...rest] = tool.replace(/[<>&]/g, "").split("__");
    return [rest.join("__"), server];
  };

  const atOnce = waiting.filter((hold) => !hold.collected);
  const result = atOnce.map((hold) => {
    const reasons = (JSON.parse(hold.rules) as string[]).flatMap((rule) => reasonOf(rule)?.[language] ?? []);
    const what = hold.agent === GATEWAY ? t.tool(...parts(hold.tool)) : t.one(hold.agent, ...parts(hold.tool));
    return { text: [[what, ...reasons].join(" "), page].join("\n"), ids: [hold.id] };
  });

  const collected = waiting.filter((hold) => hold.collected);
  if (collected.length > 0) {
    const kinds = new Map<string, Waiting[]>();
    for (const hold of collected) {
      const kind = `${hold.agent} ${hold.tool}`;
      kinds.set(kind, [...(kinds.get(kind) ?? []), hold]);
    }
    const lines = [...kinds.values()]
      .sort((a, b) => b.length - a.length)
      .map((same) => t.line(same.length, same[0]?.agent ?? "", ...parts(same[0]?.tool ?? "")));
    const shown = lines.length > MAX_LINES ? [...lines.slice(0, MAX_LINES), t.more(lines.length - MAX_LINES)] : lines;
    result.push({
      text: [t.summary(collected.length), ...shown, page].join("\n"),
      ids: collected.map((hold) => hold.id),
    });
  }
  return result;
}

/** Sends what nobody was told about yet. Returns the number of messages. Runs every two seconds on every gateway. */
export async function notify(
  db: Db,
  config: { notify: Notify; rules: Config["rules"] },
  page: string,
  send: typeof fetch = fetch,
): Promise<number> {
  return transaction(db, async (tx) => {
    // One gateway sends, the others skip this round. The lock ends with the transaction, also when the process dies.
    const { rows: lock } = await tx.query<{ mine: boolean }>("SELECT pg_try_advisory_xact_lock(4204) AS mine");
    if (!lock[0]?.mine) return 0;
    // The five seconds are for calls that were being written down when the time of the summary came.
    const { rows } = await tx.query<Waiting>(
      `SELECT id, agent, tool, rules, digest_at IS NOT NULL AS collected FROM holds
        WHERE status = 'waiting' AND expires_at > now() AND notified_at IS NULL
          AND (digest_at IS NULL OR digest_at <= now() - interval '5 seconds')
        ORDER BY created_at`,
    );
    const sent: string[] = [];
    let count = 0;
    const reasonOf = (name: string) => config.rules.find((rule) => rule.name === name)?.reason ?? null;
    for (const { text, ids } of messages(rows, config.notify.language, page, reasonOf)) {
      try {
        const response = await send(config.notify.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text }),
          redirect: "error",
          signal: AbortSignal.timeout(5_000),
        });
        if (!response.ok) throw new Error(`status ${response.status}`);
      } catch (error) {
        // What was not sent is tried again in the next round. The address is a secret, so it is not in the message.
        console.error(
          JSON.stringify({ level: "error", message: `a message was not sent: ${(error as Error).message}` }),
        );
        break;
      }
      sent.push(...ids);
      count++;
    }
    // Marked after sending. A gateway that dies in between causes a second message, which is better than none.
    if (sent.length > 0) await tx.query("UPDATE holds SET notified_at = now() WHERE id = ANY($1)", [sent]);
    return count;
  });
}
