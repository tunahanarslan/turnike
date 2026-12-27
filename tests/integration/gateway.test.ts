import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { Db } from "../../src/db.ts";
import { listHolds, useApproval } from "../../src/holds.ts";
import { verify } from "../../src/log.ts";
import { answer, call, events, KEY, newDatabase, startGateway, TOKEN, textOf, waitingHold } from "./setup.ts";

let db: Db;
let running: { stop: () => Promise<void> }[] = [];

beforeEach(async () => {
  db = await newDatabase();
});
afterEach(async () => {
  await Promise.all(running.map((one) => one.stop()));
  running = [];
  // Whatever a test did, the log must still be intact.
  if (!(db as unknown as { ended: boolean }).ended) {
    expect(await verify(db, KEY)).toMatchObject({ ok: true });
    await db.end();
  }
});

async function start(options: Parameters<typeof startGateway>[1] = {}) {
  const one = await startGateway(db, options);
  running.push(one);
  return one;
}

const refund = { orderId: "A-1002", amount: 900, currency: "TRY" };

describe("agents and tools", () => {
  test("an unknown token gets nothing", async () => {
    const { gateway } = await start();
    const response = await gateway.fetch(new Request("http://turnike.test/mcp", { method: "POST", body: "{}" }));
    expect(response.status).toBe(401);
    const wrong = new Request("http://turnike.test/mcp", {
      method: "POST",
      body: "{}",
      headers: { Authorization: `Bearer ${TOKEN}x` },
    });
    expect((await gateway.fetch(wrong)).status).toBe(401);
  });

  test("one client sees the tools of all servers, over HTTP and stdio", async () => {
    const client = await (await start()).connect();
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain("shop__refund_order");
    expect(names).toContain("office__read_file");
    // Always blocked for this agent, so there is no reason to show it.
    expect(names).not.toContain("shop__export_customers");
  });

  test("another agent sees other tools", async () => {
    const client = await (await start()).connect("token-of-the-report-bot");
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names.filter((name) => name.startsWith("shop__"))).toEqual([]);
    expect(names).toContain("office__read_file");
  });

  test("a server that is away does not take the others down", async () => {
    const one = await start({ shopFetch: () => Promise.reject(new Error("no route")) });
    const client = await one.connect();
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain("office__read_file");
    expect(names).not.toContain("shop__get_order");
    expect(textOf(await call(client, "shop__get_order", { orderId: "A-1001" }))).toContain("cannot be reached");
  });

  test("a tool that does not exist is refused", async () => {
    const client = await (await start()).connect();
    expect((await call(client, "shop__open_safe", {})).isError).toBe(true);
    expect((await call(client, "nothing", {})).isError).toBe(true);
    expect(await events(db)).toEqual([]);
  });
});

describe("allow and block", () => {
  test("an allowed call reaches the server and both ends are in the log", async () => {
    const client = await (await start()).connect();
    const result = await call(client, "shop__get_order", { orderId: "A-1001" });
    expect(textOf(result)).toContain("shipped");
    expect(textOf(await call(client, "office__read_file", { path: "handbook/tone.md" }))).toContain("Be kind");
    const log = await events(db);
    expect(log.map((entry) => entry.event)).toEqual(["allowed", "finished", "allowed", "finished"]);
    expect(log[0]).toMatchObject({ agent: "support-bot", tool: "shop__get_order", rules: ["read-orders"] });
    expect(log[0]?.call).toBe(log[1]?.call);
  });

  test("a blocked call never reaches the server, and the agent reads why", async () => {
    const one = await start();
    const result = await call(await one.connect(), "shop__export_customers", { fields: ["name"] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("Blocked by the rule no-export. Customer data stays here.");
    expect(one.done).toEqual([]);
    expect((await events(db)).map((entry) => entry.event)).toEqual(["blocked"]);
  });

  test("the daily limit holds for all gateways together, then a person decides", async () => {
    const first = await start({
      config: (c) => {
        c.holds.waitSeconds = 0;
      },
    });
    const second = await start({
      config: (c) => {
        c.holds.waitSeconds = 0;
      },
      done: first.done,
    });
    const clients = [await first.connect(), await second.connect()];
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, n) =>
        call(clients[n % 2] as never, "shop__add_note", { orderId: "A-1001", note: `note ${n}` }),
      ),
    );
    expect(results.filter((result) => !result.isError)).toHaveLength(3);
    expect(first.done).toHaveLength(3);
    const waiting = await listHolds(db, "waiting");
    expect(waiting).toHaveLength(5);
    expect(waiting[0]?.rules).toEqual(["three-notes (daily limit reached)"]);
  });
});

describe("a person decides", () => {
  test("a tool without a rule waits, and runs after the approval", async () => {
    const one = await start();
    const client = await one.connect();
    const pending = call(client, "shop__refund_order", refund);
    await waitingHold(db);
    expect(one.done).toEqual([]);
    await answer(db, true);
    expect(textOf(await pending)).toContain("refunded 900 TRY");
    expect(one.done).toHaveLength(1);
    const log = await events(db);
    expect(log.map((entry) => entry.event)).toEqual(["held", "approved", "released", "finished"]);
    expect(new Set(log.map((entry) => entry.call)).size).toBe(1);
    expect(log[1]?.by).toBe("Ayşe (1)");
  });

  test("a rejected call is not made, and the agent reads the note", async () => {
    const one = await start();
    const pending = call(await one.connect(), "shop__refund_order", refund);
    await answer(db, false, "Wrong order");
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Their note: Wrong order");
    expect(one.done).toEqual([]);
  });

  test("silence is a no", async () => {
    const one = await start({
      config: (c) => {
        c.holds.expireMinutes = 1 / 60;
      },
    });
    const result = await call(await one.connect(), "shop__refund_order", refund);
    expect(textOf(result)).toBe("Rejected: nobody answered in time. The call was not made.");
    expect(one.done).toEqual([]);
    expect((await events(db)).map((entry) => entry.event)).toEqual(["held", "expired"]);
    // Too late to approve now.
    const [hold] = await listHolds(db, "answered");
    expect(hold?.status).toBe("expired");
  });

  test("the approval is only for the arguments that were shown", async () => {
    const one = await start({
      config: (c) => {
        c.holds.waitSeconds = 0;
      },
    });
    const client = await one.connect();
    await call(client, "shop__refund_order", refund);
    await answer(db, true);
    const more = await call(client, "shop__refund_order", { ...refund, amount: 9000 });
    expect(textOf(more)).toContain("waits for a person");
    expect(one.done).toEqual([]);
    // The order of the names is not a difference.
    const same = await call(client, "shop__refund_order", { currency: "TRY", amount: 900, orderId: "A-1002" });
    expect(textOf(same)).toContain("refunded 900");
    expect(one.done).toHaveLength(1);
  });

  test("the approval is not for another tool or another agent", async () => {
    const one = await start({
      config: (c) => {
        c.holds.waitSeconds = 0;
        c.rules = [];
      },
    });
    const args = { customerId: "c-01" };
    await call(await one.connect(), "shop__delete_customer", args);
    await answer(db, true);
    const other = await call(await one.connect("token-of-the-report-bot"), "shop__delete_customer", args);
    expect(textOf(other)).toContain("waits for a person");
    expect(one.done).toEqual([]);
  });

  test("one approval is one call", async () => {
    const one = await start({
      config: (c) => {
        c.holds.waitSeconds = 0;
      },
    });
    const client = await one.connect();
    await call(client, "shop__refund_order", refund);
    await answer(db, true);
    await call(client, "shop__refund_order", refund);
    const again = await call(client, "shop__refund_order", refund);
    expect(textOf(again)).toContain("waits for a person");
    expect(one.done).toHaveLength(1);
  });

  test("ten identical calls on two gateways share one question and one approval runs once", async () => {
    const first = await start();
    const second = await start({ done: first.done });
    const clients = [await first.connect(), await second.connect()];
    const pending = Array.from({ length: 10 }, (_, n) => call(clients[n % 2] as never, "shop__refund_order", refund));
    await waitingHold(db);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await listHolds(db, "waiting")).toHaveLength(1);
    await answer(db, true);
    const results = await Promise.all(pending);
    expect(results.filter((result) => !result.isError)).toHaveLength(1);
    expect(first.done).toHaveLength(1);
  });

  test("of many gateways that reach for one approval at the same moment, one gets it", async () => {
    const one = await start({ config: (config) => (config.holds.waitSeconds = 0) });
    await call(await one.connect(), "shop__refund_order", refund);
    const hold = await waitingHold(db);
    expect(await useApproval(db, KEY, hold.id)).toBe(false);
    await answer(db, true);
    const got = await Promise.all(Array.from({ length: 8 }, () => useApproval(db, KEY, hold.id)));
    expect(got.filter(Boolean)).toHaveLength(1);
  });

  test("nothing is done for an agent that has gone, and the approval waits for its next try", async () => {
    const one = await start();
    const client = await one.connect();
    const gone = new AbortController();
    const lost = client.callTool({ name: "shop__refund_order", arguments: refund }, { signal: gone.signal });
    await waitingHold(db);
    gone.abort();
    await expect(lost).rejects.toThrow();
    await answer(db, true);
    await new Promise((resolve) => setTimeout(resolve, 1_200)); // longer than the gateway sleeps between two looks
    expect(one.done).toEqual([]);
    expect(textOf(await call(client, "shop__refund_order", refund))).toContain("refunded 900 TRY");
    expect(one.done).toHaveLength(1);
  });

  test("a gateway that disappears does not lose the question or the answer", async () => {
    const first = await start();
    const second = await start({ done: first.done });
    const lost = call(await first.connect(), "shop__refund_order", refund).catch(() => "connection lost");
    const { id } = await waitingHold(db);
    await first.gateway.close();
    await lost;
    // The person answers while no gateway has an open connection for this call.
    await answer(db, true);
    const result = await call(await second.connect(), "shop__refund_order", refund);
    expect(textOf(result)).toContain("refunded 900 TRY");
    expect(first.done).toHaveLength(1);
    expect((await listHolds(db, "answered"))[0]).toMatchObject({ id, status: "used" });
  });

  test("an approval that nobody picks up ends", async () => {
    const one = await start({
      config: (c) => {
        c.holds.waitSeconds = 0;
      },
    });
    const client = await one.connect();
    await call(client, "shop__refund_order", refund);
    await answer(db, true);
    await db.query("UPDATE holds SET usable_until = now() - interval '1 second'");
    const late = await call(client, "shop__refund_order", refund);
    expect(textOf(late)).toContain("The approval was not used in time");
    expect(one.done).toEqual([]);
  });

  test("an agent cannot bury the approvers under questions", async () => {
    const one = await start({
      config: (c) => {
        c.holds.waitSeconds = 0;
      },
    });
    const client = await one.connect();
    for (let n = 1; n <= 5; n++) await call(client, "shop__refund_order", { ...refund, amount: n });
    const sixth = await call(client, "shop__refund_order", { ...refund, amount: 6 });
    expect(textOf(sixth)).toContain("Too many of your calls");
    expect(await listHolds(db, "waiting")).toHaveLength(5);
  });
});

describe("secrets and failures", () => {
  test("a secret in the arguments reaches the server but is stored nowhere", async () => {
    const one = await start();
    const secret = "hunter2-hunter2";
    const args = { orderId: "A-1", note: `password: ${secret}`, extra: { apiKey: secret } };
    const client = await one.connect();
    await call(client, "shop__add_note", args);
    const pending = call(client, "shop__change_address", { orderId: "A-1", address: "x", token: secret });
    await answer(db, true);
    await pending;
    expect(JSON.stringify(one.done)).toContain(secret);
    const { rows } = await db.query("SELECT entry AS t FROM log UNION ALL SELECT holds::text FROM holds");
    expect(rows.length).toBeGreaterThan(5);
    expect(rows.map((row) => row.t).join()).not.toContain("hunter2");
    expect(rows.map((row) => row.t).join()).toContain("[hidden: token, 15 characters]");
  });

  test("without the database nothing is forwarded", async () => {
    const one = await start();
    const client = await one.connect();
    await client.listTools();
    await db.end();
    const result = await call(client, "shop__add_note", { orderId: "A-1", note: "x" });
    expect(textOf(result)).toContain("the call was not made");
    expect(one.done).toEqual([]);
  });

  test("a call that fails half way is reported as unknown and never sent twice", async () => {
    let sent = 0;
    const { createShop } = await import("../../demo/shop.ts");
    const shop = createShop([]);
    const one = await start({
      shopFetch: async (url, init) => {
        if (String(init?.body).includes('"tools/call"')) {
          sent++;
          throw new Error("connection reset");
        }
        return shop.fetch(new Request(url, init));
      },
    });
    const client = await one.connect();
    const result = await call(client, "shop__add_note", { orderId: "A-1", note: "x" });
    expect(textOf(result)).toContain("not known whether the call was carried out");
    expect(sent).toBe(1);
    expect((await events(db)).map((entry) => entry.event)).toEqual(["allowed", "failed"]);
  });
});
