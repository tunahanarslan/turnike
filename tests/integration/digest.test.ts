import { afterEach, beforeEach, expect, test } from "vitest";
import type { Config } from "../../src/config.ts";
import type { Db } from "../../src/db.ts";
import { listHolds } from "../../src/holds.ts";
import { verify } from "../../src/log.ts";
import { notify } from "../../src/notify.ts";
import { compileRule, ruleSchema } from "../../src/rules.ts";
import { answer, call, events, KEY, newDatabase, startGateway, textOf } from "./setup.ts";

// Calls of low risk are asked about once a day, together. Everything else is asked about at once.

let db: Db;
let running: { stop: () => Promise<void> }[] = [];
let sent: string[];

beforeEach(async () => {
  db = await newDatabase();
  sent = [];
});
afterEach(async () => {
  await Promise.all(running.map((one) => one.stop()));
  running = [];
  expect(await verify(db, KEY)).toMatchObject({ ok: true });
  await db.end();
});

const rule = (input: object) => compileRule(ruleSchema.parse(input));
const configure = (config: Config) => {
  config.holds.digest = { at: "17:00", timeZone: "Europe/Istanbul", maxWaitingPerAgent: 60 };
  config.holds.waitSeconds = 50;
  config.rules = [
    rule({ name: "notes", action: "hold", tools: ["shop__add_note"], digest: true, reason: "Notes can wait." }),
    rule({ name: "secret-notes", action: "hold", tools: ["shop__add_note"], when: { note: { matches: "secret" } } }),
    rule({ name: "refunds", action: "hold", tools: ["shop__refund_order"], reason: "Money needs a team lead." }),
  ];
};

async function start() {
  const one = await startGateway(db, { config: configure });
  running.push(one);
  const round = (send: typeof fetch = receiver) =>
    notify(
      db,
      { notify: { url: "https://chat.example/hook/abc", language: "en" }, rules: one.config.rules },
      "P",
      send,
    );
  return { ...one, round };
}
const receiver: typeof fetch = async (_, init) => {
  sent.push(JSON.parse(String(init?.body)).text);
  return new Response("ok");
};
/** Turns the clock: the time of the summary was a minute ago. */
const summaryTime = () =>
  db.query("UPDATE holds SET digest_at = now() - interval '1 minute' WHERE digest_at IS NOT NULL");
const note = (i: number, text = "called back") => ({ orderId: `A-${i}`, note: text });
const refund = { orderId: "A-1002", amount: 900, currency: "TRY" };

test("50 calls of low risk make one summary, and the call of high risk is asked at once and is not in it", async () => {
  const { connect, round, done } = await start();
  const client = await connect();
  const started = performance.now();
  await Promise.all(Array.from({ length: 50 }, (_, i) => call(client, "shop__add_note", note(i))));
  // Nobody will look before the summary, so the agent is not kept on the line for the 50 seconds of these tests.
  expect(performance.now() - started).toBeLessThan(40_000);
  expect(await round()).toBe(0);

  const waiting = call(client, "shop__refund_order", refund);
  for (let i = 0; i < 100 && sent.length === 0; i++) await round();
  expect(sent).toEqual(["support-bot waits for you: refund_order on shop. Money needs a team lead.\nP"]);

  await summaryTime();
  expect(await round()).toBe(1);
  expect(sent[1]).toBe("Daily summary: 50 calls wait for you.\n50 × support-bot, add_note on shop\nP");
  expect(await round()).toBe(0);
  expect(sent).toHaveLength(2);

  // The page keeps them apart in the same way.
  expect((await listHolds(db, "waiting")).map((hold) => hold.tool)).toEqual(["shop__refund_order"]);
  expect(await listHolds(db, "digest")).toHaveLength(50);
  await answer(db, false);
  await waiting;
  expect(done).toEqual([]);
});

test("one rule without digest is enough to be asked at once", async () => {
  const client = await (await start()).connect();
  const pending = call(client, "shop__add_note", note(1, "a secret note"));
  const { hold } = await answer(db, false);
  expect(hold).toMatchObject({ digestAt: null, rules: ["notes", "secret-notes"] });
  await pending;
  expect(await listHolds(db, "digest")).toEqual([]);
});

test("a call that no rule knows is never in the summary", async () => {
  const client = await (await start()).connect();
  const pending = call(client, "shop__delete_customer", { customerId: "c-1" });
  expect((await answer(db, false)).hold.digestAt).toBeNull();
  await pending;
});

test("the agent is told when the summary comes, and after the approval the call runs once", async () => {
  const { connect, done } = await start();
  const client = await connect();
  const first = await call(client, "shop__add_note", note(1));
  const [hold] = await listHolds(db, "digest");
  expect(textOf(first)).toContain(`which a person gets at ${hold?.digestAt?.toISOString()}`);
  expect((await events(db)).at(-1)).toMatchObject({
    event: "held",
    detail: `for the summary at ${hold?.digestAt?.toISOString()}`,
  });
  // Asking again before that opens no second question.
  await call(client, "shop__add_note", note(1));
  expect(await listHolds(db, "digest")).toHaveLength(1);

  // The agent comes back hours after the approval, which is too late for a call that is asked at once.
  const { answerHold } = await import("../../src/holds.ts");
  const yes = { id: hold?.id ?? "", approve: true, seenHash: hold?.argsHash ?? "", by: "Ayşe (1)", note: "" };
  expect(await answerHold(db, KEY, yes, 10)).toBe("done");
  await db.query("UPDATE holds SET usable_until = usable_until - interval '20 hours'");
  expect(textOf(await call(client, "shop__add_note", note(1)))).toBe('"note added"');
  expect(done).toHaveLength(1);
});

test("the summary comes at 17:00 in Istanbul, today or tomorrow, and counts as rejected a day later", async () => {
  const client = await (await start()).connect();
  await call(client, "shop__add_note", note(1));
  const [hold] = await listHolds(db, "digest");
  const at = hold?.digestAt ?? new Date(0);
  expect(at.toLocaleTimeString("en-GB", { timeZone: "Europe/Istanbul" })).toBe("17:00:00");
  expect(at.getTime()).toBeGreaterThan(Date.now());
  expect(at.getTime()).toBeLessThanOrEqual(Date.now() + 24 * 60 * 60 * 1000);
  expect((hold?.expiresAt.getTime() ?? 0) - at.getTime()).toBe(24 * 60 * 60 * 1000);
});

test("waiting calls of low risk do not use up the places of the others", async () => {
  const { connect } = await start();
  const client = await connect();
  // 60 places for the summary and 5 for the rest, see the config of these tests.
  const results = await Promise.all(Array.from({ length: 61 }, (_, i) => call(client, "shop__add_note", note(i))));
  expect(results.filter((result) => textOf(result).startsWith("Too many"))).toHaveLength(1);
  const pending = call(client, "shop__refund_order", refund);
  expect((await answer(db, false)).hold.tool).toBe("shop__refund_order");
  await pending;
});

test("two gateways send one message, and a message that failed is sent again", async () => {
  const { connect, round } = await start();
  const client = await connect();
  await call(client, "shop__add_note", note(1));
  await summaryTime();
  expect(await round(async () => new Response("no", { status: 500 }))).toBe(0);
  expect(
    await round(async () => {
      throw new Error("no connection");
    }),
  ).toBe(0);
  const slow: typeof fetch = async (url, init) => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    return receiver(url, init);
  };
  await Promise.all(Array.from({ length: 6 }, () => round(slow)));
  expect(sent).toHaveLength(1);
});

test("an answered call is not in the summary any more", async () => {
  const { connect, round } = await start();
  const client = await connect();
  await call(client, "shop__add_note", note(1));
  await call(client, "shop__add_note", note(2));
  await db.query("UPDATE holds SET status = 'rejected' WHERE args LIKE '%A-1%'");
  await summaryTime();
  await round();
  expect(sent).toEqual(["Daily summary: 1 call waits for you.\n1 × support-bot, add_note on shop\nP"]);
});
