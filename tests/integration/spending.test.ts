import { afterEach, beforeEach, expect, test } from "vitest";
import type { Done } from "../../demo/shop.ts";
import type { Config } from "../../src/config.ts";
import type { Db } from "../../src/db.ts";
import { listHolds } from "../../src/holds.ts";
import { forgetOldTasks } from "../../src/limits.ts";
import { verify } from "../../src/log.ts";
import { answer, call, events, KEY, newDatabase, startGateway, TOKEN, textOf } from "./setup.ts";

// What one task may use. The add_note rule of the test config also has a limit of its own, three per day,
// so most tests here take it away.

let db: Db;
let running: { stop: () => Promise<void> }[] = [];

beforeEach(async () => {
  db = await newDatabase();
});
afterEach(async () => {
  await Promise.all(running.map((one) => one.stop()));
  running = [];
  expect(await verify(db, KEY)).toMatchObject({ ok: true });
  await db.end();
});

async function start(limits: Partial<Config["limits"]>, price = 0, keepPerDay = false, done: Done[] = []) {
  const one = await startGateway(db, {
    done,
    config: (config) => {
      Object.assign(config.limits, limits);
      config.priceOf = () => price;
      for (const rule of config.rules) if (!keepPerDay) delete rule.perDay;
    },
  });
  running.push(one);
  return one;
}
type Client = Awaited<ReturnType<Awaited<ReturnType<typeof startGateway>>["connect"]>>;
const note = (client: Client, i: number) => call(client, "shop__add_note", { orderId: "A-1", note: `${i}` });
const refund = { orderId: "A-1002", amount: 900, currency: "TRY" };
const made = async (results: Promise<Awaited<ReturnType<typeof call>>>[]) =>
  (await Promise.all(results)).filter((result) => !result.isError).length;

test("the last call inside the limit is made, the next one is stopped before it is made", async () => {
  const { connect, done } = await start({ task: { calls: 3 } });
  const client = await connect(TOKEN, "ticket-118");
  for (const i of [1, 2, 3]) expect((await note(client, i)).isError, `call ${i}`).toBeFalsy();
  expect(textOf(await note(client, 4))).toBe(
    "Stopped: the limit of this task is reached (3 calls). The call was not made. Do not try again, tell your user.",
  );
  expect(done).toHaveLength(3);
  expect((await events(db)).at(-1)).toMatchObject({
    event: "blocked",
    task: "ticket-118",
    detail: "the limit of this task is reached (3 calls)",
  });
});

test("a cost that is exactly the limit is still inside", async () => {
  // In JavaScript 0.1 + 0.1 + 0.1 is more than 0.3. The database counts in decimal numbers.
  const { connect, done } = await start({ task: { cost: 0.3 } }, 0.1);
  const client = await connect(TOKEN, "a");
  for (const i of [1, 2, 3]) expect((await note(client, i)).isError, `call ${i}`).toBeFalsy();
  expect(textOf(await note(client, 4))).toContain("estimated cost 0.3");
  expect(done).toHaveLength(3);
});

test("one call that costs more than the whole limit is never made", async () => {
  const { connect, done } = await start({ task: { cost: 0.3 } }, 0.31);
  expect((await note(await connect(TOKEN, "a"), 1)).isError).toBe(true);
  expect(done).toEqual([]);
});

test("60 calls at the same moment on two gateways cannot take more than the ten places", async () => {
  const done: Done[] = [];
  const limits = { task: { calls: 10 } };
  const clients = await Promise.all(
    [await start(limits, 0, false, done), await start(limits, 0, false, done)].map((one) => one.connect(TOKEN, "race")),
  );
  const results = Array.from({ length: 60 }, (_, i) => note(clients[i % 2] as Client, i));
  expect(await made(results)).toBe(10);
  expect(done).toHaveLength(10);
  expect((await events(db)).filter((entry) => entry.event === "blocked")).toHaveLength(50);
});

test("the same race for the cost", async () => {
  const { connect, done } = await start({ task: { cost: 1 } }, 0.15);
  const client = await connect(TOKEN, "race");
  expect(await made(Array.from({ length: 30 }, (_, i) => note(client, i)))).toBe(6);
  expect(done).toHaveLength(6);
});

test("every task has its own limit, and everything without a task shares one", async () => {
  const { connect } = await start({ task: { calls: 1 } });
  expect((await note(await connect(TOKEN, "a"), 1)).isError).toBeFalsy();
  expect((await note(await connect(TOKEN, "b"), 1)).isError).toBeFalsy();
  expect((await note(await connect(TOKEN, "a"), 2)).isError).toBe(true);
  expect((await note(await connect(), 1)).isError).toBeFalsy();
  expect((await note(await connect(), 2)).isError).toBe(true);
});

test("an agent that invents a new task for every call meets the limit of the day", async () => {
  const { connect } = await start({ task: { calls: 2 }, day: { calls: 3 } });
  const results = [];
  for (const task of ["a", "b", "c", "d"]) results.push(await note(await connect(TOKEN, task), 1));
  expect(results.map((result) => result.isError ?? false)).toEqual([false, false, false, true]);
  expect(textOf(results[3] as never)).toContain("the limit of this day is reached (3 calls)");
  // The stopped call has not used a place of its task either.
  const { rows } = await db.query("SELECT scope FROM spending WHERE scope LIKE 'task %' ORDER BY scope");
  expect(rows.map((row) => row.scope)).toEqual(["task a", "task b", "task c"]);
});

test("a call that is stopped does not use up the daily limit of its rule", async () => {
  const { connect } = await start({ task: { calls: 1 } }, 0, true);
  const client = await connect(TOKEN, "a");
  for (const i of [1, 2, 3, 4]) await note(client, i);
  expect((await db.query("SELECT used FROM daily_use")).rows).toEqual([{ used: 1 }]);
});

test("nobody is asked about a call that could not be made anyway", async () => {
  const { connect } = await start({ task: { calls: 1 } });
  const client = await connect(TOKEN, "a");
  await note(client, 1);
  expect(textOf(await call(client, "shop__refund_order", refund))).toContain("the limit of this task is reached");
  expect(await listHolds(db, "waiting")).toEqual([]);
});

test("an approved call is counted too, and at the limit the approval stays unused", async () => {
  const { connect, done } = await start({ task: { calls: 1 } });
  const client = await connect(TOKEN, "a");
  const pending = call(client, "shop__refund_order", refund);
  const { hold } = await answer(db, true);
  expect((await pending).isError).toBeFalsy();
  expect((await events(db)).find((entry) => entry.event === "released")).toMatchObject({ call: hold.id, task: "a" });
  expect((await note(client, 1)).isError).toBe(true);

  const other = await connect(TOKEN, "b");
  const second = call(other, "shop__refund_order", { ...refund, amount: 901 });
  for (let i = 0; (await listHolds(db, "waiting")).length === 0 && i < 100; i++)
    await new Promise((r) => setTimeout(r, 20));
  // While the question is open, the task uses its only place for something else.
  await note(other, 1);
  await answer(db, true);
  expect(textOf(await second)).toContain("the limit of this task is reached");
  expect(done.map((one) => one.tool)).toEqual(["refund_order", "add_note"]);
  const { rows } = await db.query("SELECT status FROM holds ORDER BY created_at");
  expect(rows.map((row) => row.status)).toEqual(["used", "approved"]);
});

test("the name of a task has a simple form", async () => {
  const { gateway } = await start({});
  const ask = (task: string) =>
    gateway.fetch(
      new Request("http://turnike.test/mcp", {
        method: "POST",
        headers: { Authorization: `Bearer ${TOKEN}`, "Turnike-Task": task },
        body: "{}",
      }),
    );
  expect((await ask("a b")).status).toBe(400);
  expect((await ask("x".repeat(101))).status).toBe(400);
  expect((await ask("x".repeat(100))).status).not.toBe(401);
  expect(await (await ask("ticket:118.a_b-c")).text()).not.toContain("Turnike-Task has");
});

test("a task that was quiet for 30 days is forgotten", async () => {
  const { connect } = await start({ task: { calls: 5 } });
  await note(await connect(TOKEN, "old"), 1);
  await db.query("UPDATE spending SET last_at = now() - interval '31 days'");
  await note(await connect(TOKEN, "new"), 1);
  await forgetOldTasks(db);
  expect((await db.query("SELECT scope FROM spending")).rows).toEqual([{ scope: "task new" }]);
});
