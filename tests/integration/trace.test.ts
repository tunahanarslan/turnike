import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test } from "vitest";
import { parse } from "yaml";
import { createShop } from "../../demo/shop.ts";
import type { Db } from "../../src/db.ts";
import { compare, expectedSchema, traceOf, traceSchema } from "../../src/trace.ts";
import { answer, call, newDatabase, startGateway, TOKEN } from "./setup.ts";

let db: Db;
let one: Awaited<ReturnType<typeof startGateway>>;
beforeEach(async () => {
  db = await newDatabase();
  one = await startGateway(db, { config: (config) => Object.assign(config.holds, { waitSeconds: 0 }) });
});
afterEach(async () => {
  await one.stop();
  await db.end();
});

const orderId = "A-1003";
const refund = { orderId, amount: 249.9, currency: "TRY" };
const expected = expectedSchema.parse(parse(readFileSync("demo/traces/return.expected.yaml", "utf8")));

test("what an agent did comes out of the log and can be compared", async () => {
  const agent = await one.connect(TOKEN, "return-1");
  const other = await one.connect(TOKEN, "return-2");
  await call(agent, "shop__get_order", { orderId });
  await call(other, "shop__get_order", { orderId: "A-1001" });
  // Held by the rules of these tests: asked twice, approved, picked up. It is still one call.
  await call(agent, "shop__refund_order", refund);
  await call(agent, "shop__refund_order", refund);
  await answer(db, true);
  await call(agent, "shop__refund_order", refund);
  await call(agent, "shop__add_note", { orderId, note: "password: hunter2hunter2" });
  await call(agent, "shop__send_email", { to: "a@example.com", subject: "s", body: "b" });

  const trace = await traceOf(db, "return-1");
  expect(traceSchema.parse(JSON.parse(JSON.stringify(trace)))).toEqual(trace);
  expect(trace.map((made) => `${made.tool} ${made.outcome}`)).toEqual([
    "shop__get_order made",
    "shop__refund_order made",
    "shop__add_note made",
    "shop__send_email waiting",
  ]);
  expect(JSON.stringify(trace)).not.toContain("hunter2");
  // The email still waits for a person, so the task is not finished.
  expect(compare(expected, trace).map((step) => step.kind)).toEqual(["ok", "ok", "ok", "different"]);

  expect(await traceOf(db, "return-2")).toHaveLength(1);
  expect(await traceOf(db, "return-1", "report-bot")).toEqual([]);
  expect(await traceOf(db, "return")).toEqual([]);
});

test("a call that was rejected or blocked is in the trace as what it was", async () => {
  const agent = await one.connect(TOKEN, "bad-day");
  await call(agent, "shop__export_customers", { fields: ["name"] });
  await call(agent, "shop__refund_order", refund);
  await answer(db, false);
  await call(agent, "shop__refund_order", refund);
  expect((await traceOf(db, "bad-day")).map((made) => made.outcome)).toEqual(["blocked", "rejected"]);
});

test("a call that got no answer is unknown and does not count as made", async () => {
  const shop = createShop([]);
  const two = await startGateway(db, {
    shopFetch: async (url, init) => {
      if (String(init?.body).includes('"tools/call"')) throw new Error("connection lost");
      return shop.fetch(new Request(url, init));
    },
  });
  await call(await two.connect(TOKEN, "cut-off"), "shop__get_order", { orderId });
  await two.stop();
  const trace = await traceOf(db, "cut-off");
  expect(trace.map((made) => made.outcome)).toEqual(["unknown"]);
  expect(compare(expected, trace)[0]).toMatchObject({ kind: "different", why: ["it was unknown, expected made"] });
});
