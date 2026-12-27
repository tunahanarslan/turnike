import { expect, test } from "vitest";
import type { Entry } from "../../src/log.ts";
import { summarize, toCsv } from "../../src/report.ts";

let seq = 0;
const entry = (call: string, event: Entry["event"], extra: Partial<Entry> = {}): Entry => ({
  seq: ++seq,
  at: "2026-12-27T10:00:00.000Z",
  call,
  event,
  agent: "bot",
  tool: "shop__pay",
  ...extra,
});

test("one line per call says who decided and how it ended", () => {
  const lines = summarize([
    entry("1", "allowed", { rules: ["small"], args: { b: 1, a: 2 } }),
    entry("2", "held", { args: {} }),
    entry("1", "finished", { detail: "ok" }),
    entry("2", "approved", { by: "Ayşe (1)", detail: "looks right" }),
    entry("2", "released", { by: "Ayşe (1)" }),
    entry("3", "held"),
    entry("3", "expired", { detail: "nobody answered in time" }),
    entry("4", "blocked", { rules: ["never"] }),
    entry("5", "held"),
    entry("5", "rejected", { by: "Can (2)" }),
    entry("6", "held"),
  ]);
  expect(lines.map((line) => [line.decision, line.decidedBy, line.result])).toEqual([
    ["allowed", "rule small", "ok"],
    ["approved", "Ayşe (1): looks right", "started, no end in the log"],
    ["rejected", "nobody answered in time", "not made"],
    ["blocked", "rule never", "not made"],
    ["rejected", "Can (2)", "not made"],
    ["waiting", "", "not made"],
  ]);
  expect(lines[0]?.args).toBe('{"a":2,"b":1}');
});

test("an approved call that the agent never picked up was not made", () => {
  const [line] = summarize([
    entry("1", "held"),
    entry("1", "approved", { by: "Ayşe (1)" }),
    entry("1", "expired", { detail: "approved, but the agent did not come back for it" }),
  ]);
  expect(line).toMatchObject({ decision: "approved", result: "not made, the agent did not come back" });
});

test("the file opens in a spreadsheet without running anything", () => {
  const csv = toCsv(summarize([entry("1", "blocked", { tool: "=cmd()", rules: ['a"b'] })]), "tr");
  expect(csv.startsWith('\uFEFF"Zaman (UTC)","Ajan"')).toBe(true);
  expect(csv).toContain(`"'=cmd()"`);
  expect(csv).toContain('"engellendi","rule a""b","yapılmadı"');
});
