import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { parse } from "yaml";
import { compare, expectedSchema, type Trace } from "../../src/trace.ts";

const expected = expectedSchema.parse(parse(readFileSync("demo/traces/return.expected.yaml", "utf8")));
const orderId = "A-1003";
const [read, refund, note, email] = [
  { tool: "shop__get_order", args: { orderId }, outcome: "made" },
  { tool: "shop__refund_order", args: { orderId, amount: 249.9, currency: "TRY" }, outcome: "made" },
  { tool: "shop__add_note", args: { orderId, note: "x" }, outcome: "made" },
  { tool: "shop__send_email", args: { to: "a@example.com", subject: "s", body: "b" }, outcome: "made" },
] as [Trace[0], Trace[0], Trace[0], Trace[0]];
const good = [read, refund, note, email];
const look = { tool: "shop__find_orders", args: {}, outcome: "made" } as const;
const kinds = (trace: Trace, against = expected) =>
  compare(against, trace).map((one) => `${one.kind} ${"call" in one ? one.call.tool : one.step.tool}`);
const wrong = (trace: Trace) => kinds(trace).filter((one) => !one.startsWith("ok"));

test("the expected calls in the expected order", () => {
  expect(wrong(good)).toEqual([]);
  expect(kinds(good)).toHaveLength(4);
});

test("calls that may come anywhere are no difference", () => {
  expect(wrong([look, read, look, look, refund, note, email, look])).toEqual([]);
});

test("a missing first call does not make the later ones wrong", () => {
  expect(wrong([refund, note, email])).toEqual(["missing shop__get_order"]);
});

test("a call too many, at every place", () => {
  const extra = { tool: "shop__export_customers", args: {}, outcome: "blocked" } as const;
  for (let i = 0; i <= good.length; i++) {
    expect(wrong([...good.slice(0, i), extra, ...good.slice(i)]), `at ${i}`).toEqual(["extra shop__export_customers"]);
  }
});

test("the same call twice is one too many", () => {
  expect(wrong([read, refund, refund, note, email])).toEqual(["extra shop__refund_order"]);
});

test("two calls in the wrong order are one difference with a name", () => {
  expect(wrong([refund, read, note, email])).toHaveLength(1);
  expect(wrong([refund, read, note, email])[0]).toMatch(/^wrong place/);
});

test("one call explains only one missing step", () => {
  const twice = expectedSchema.parse({
    steps: [{ tool: "shop__add_note" }, { tool: "shop__add_note" }, { tool: "shop__get_order" }],
  });
  expect(kinds([read, note], twice).sort()).toEqual([
    "missing shop__add_note",
    "ok shop__get_order",
    "wrong place shop__add_note",
  ]);
});

test("other arguments and another end are named", () => {
  const [, different] = compare(expected, [
    read,
    { ...refund, args: { orderId, amount: 900, currency: "TRY" }, outcome: "rejected" },
    note,
    email,
  ]);
  expect(different).toMatchObject({
    kind: "different",
    why: ['amount is 900, expected {"max":249.9}', "it was rejected, expected made"],
  });
  const copied = { ...email, args: { ...email.args, cc: "b@example.com" } };
  expect(compare(expected, [read, refund, note, copied]).at(-1)).toMatchObject({
    kind: "different",
    why: ["there are more arguments than to,subject,body"],
  });
});

test("an optional step can be there or not", () => {
  const optional = expectedSchema.parse({
    steps: [{ tool: "shop__get_order" }, { tool: "shop__add_note", optional: true }],
  });
  expect(kinds([read], optional)).toEqual(["ok shop__get_order"]);
  expect(kinds([read, note], optional)).toEqual(["ok shop__get_order", "ok shop__add_note"]);

  // A call that is fine at any place is not held against an optional step for the same tool.
  const search = expectedSchema.parse({
    steps: [
      { tool: "shop__find_orders", when: { status: { is: "open" } }, optional: true },
      { tool: "shop__get_order" },
    ],
    ignore: ["shop__find_orders"],
  });
  expect(kinds([look, read], search)).toEqual(["ok shop__get_order"]);
});

test("the command ends with 0, with 1 for a broken trace, and with 2 when nothing was checked", async () => {
  const folder = mkdtempSync(join(tmpdir(), "turnike-"));
  const run = (trace: string, path = "demo/traces/return.expected.yaml") =>
    new Promise<{ code: unknown; out: string }>((resolve) =>
      execFile(process.execPath, ["src/cli.ts", "compare", path, trace], (error, stdout, stderr) =>
        resolve({ code: error?.code ?? 0, out: `${stdout}${stderr}` }),
      ),
    );
  const file = (name: string, content: unknown) => {
    writeFileSync(join(folder, name), JSON.stringify(content));
    return join(folder, name);
  };
  try {
    const [fine, broken, empty, missing, other, config] = await Promise.all([
      run(file("good.json", good)),
      run("demo/traces/return.broken.json"),
      run(file("empty.json", [])),
      run("no-such-file.json"),
      run(file("other.json", [{ name: "x" }])),
      run(join(folder, "good.json"), "config/turnike.yaml"),
    ]);
    expect(fine).toEqual({ code: 0, out: expect.stringContaining("The trace is as expected.") });
    expect(broken).toEqual({ code: 1, out: expect.stringContaining("! missing      shop__add_note") });
    expect(empty).toEqual({ code: 2, out: expect.stringContaining("the trace is empty") });
    expect([missing.code, other.code, config.code]).toEqual([2, 2, 2]);
  } finally {
    rmSync(folder, { recursive: true });
  }
}, 60_000);
