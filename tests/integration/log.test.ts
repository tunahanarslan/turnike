import { afterEach, beforeEach, expect, test } from "vitest";
import { type Db, transaction } from "../../src/db.ts";
import { append, head, type NewEntry, recent, verify } from "../../src/log.ts";
import { KEY, newDatabase } from "./setup.ts";

let db: Db;
beforeEach(async () => {
  db = await newDatabase();
});
afterEach(() => db.end());

const entry = (n: number): NewEntry => ({
  event: "allowed",
  call: `call-${n}`,
  agent: "bot",
  tool: "shop__get_order",
  args: { n },
});
const write = (n: number) => transaction(db, (tx) => append(tx, KEY, entry(n)));

/** What somebody with full access to the database can do. */
async function asOwner(sql: string) {
  await db.query("ALTER TABLE log DISABLE TRIGGER log_append_only");
  await db.query(sql);
  await db.query("ALTER TABLE log ENABLE TRIGGER log_append_only");
}

test("an empty log and an untouched log are fine", async () => {
  expect(await verify(db, KEY)).toEqual({ ok: true, entries: 0, head: null });
  for (const n of [1, 2, 3]) await write(n);
  expect(await verify(db, KEY)).toMatchObject({ ok: true, entries: 3, head: { seq: 3 } });
});

test("a changed entry is found, with its number", async () => {
  for (const n of [1, 2, 3, 4]) await write(n);
  await asOwner(`UPDATE log SET entry = replace(entry, '"n":2', '"n":9') WHERE seq = 2`);
  expect(await verify(db, KEY)).toEqual({
    ok: false,
    entries: 1,
    seq: 2,
    problem: "entry 2 was changed after it was written",
  });
});

test("a removed entry is found", async () => {
  for (const n of [1, 2, 3]) await write(n);
  await asOwner("DELETE FROM log WHERE seq = 2");
  expect(await verify(db, KEY)).toMatchObject({ ok: false, seq: 2, problem: "entry 2 is missing" });
});

test("a chain that was built again without the key is found", async () => {
  for (const n of [1, 2]) await write(n);
  await asOwner("DELETE FROM log");
  for (const n of [1, 5]) await transaction(db, (tx) => append(tx, "a guess of somebody who has no key", entry(n)));
  expect(await verify(db, KEY)).toMatchObject({ ok: false, seq: 1 });
});

test("entries removed from the end are only found with a head that was kept somewhere else", async () => {
  for (const n of [1, 2, 3]) await write(n);
  const kept = await head(db);
  await asOwner("DELETE FROM log WHERE seq = 3");
  expect(await verify(db, KEY)).toMatchObject({ ok: true, entries: 2 });
  expect(await verify(db, KEY, kept ?? undefined)).toMatchObject({
    ok: false,
    problem: "entries after 2 were removed, there were at least 3",
  });
});

test("the database itself refuses to change or remove entries", async () => {
  await write(1);
  await expect(db.query("UPDATE log SET entry = 'x'")).rejects.toThrow("append only");
  await expect(db.query("DELETE FROM log")).rejects.toThrow("append only");
  await expect(db.query("TRUNCATE log")).rejects.toThrow("append only");
});

test("many writers at once make one chain without gaps", async () => {
  await Promise.all(Array.from({ length: 60 }, (_, n) => write(n)));
  expect(await verify(db, KEY)).toMatchObject({ ok: true, entries: 60 });
});

test("an entry disappears together with the work that failed", async () => {
  await write(1);
  const failing = transaction(db, async (tx) => {
    await append(tx, KEY, entry(2));
    throw new Error("the rest failed");
  });
  await expect(failing).rejects.toThrow("the rest failed");
  await write(3);
  expect(await verify(db, KEY)).toMatchObject({ ok: true, entries: 2 });
});

test("odd characters from an agent do not break the log", async () => {
  const odd = { text: "zero \u0000, half a pair \ud800, right to left \u202e, emoji 🧾", ["__proto__"]: "kept" };
  await transaction(db, (tx) => append(tx, KEY, { ...entry(1), args: JSON.parse(JSON.stringify(odd)) }));
  expect(await verify(db, KEY)).toMatchObject({ ok: true, entries: 1 });
  expect((await recent(db, {}))[0]?.args).toMatchObject({ text: odd.text });
});

test("the log can be searched, and % is not a wildcard", async () => {
  await write(1);
  await write(22);
  expect(await recent(db, { search: "CALL-22" })).toHaveLength(1);
  expect(await recent(db, { search: "%" })).toHaveLength(0);
  expect((await recent(db, { limit: 1 }))[0]?.call).toBe("call-22");
});
