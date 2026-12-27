import { expect, test } from "vitest";
import { messages } from "../../src/notify.ts";

const hold = (over: object = {}) => ({
  id: "1",
  agent: "support-bot",
  tool: "shop__refund_order",
  rules: '["large"]',
  collected: false,
  ...over,
});
const reason = (name: string) => (name === "large" ? { en: "Ask a lead.", tr: "Lidere sor." } : null);
const texts = (holds: ReturnType<typeof hold>[], language: "en" | "tr" = "en") =>
  messages(holds, language, "https://turnike.example", reason).map((message) => message.text);

test("one message per call, one for all collected calls", () => {
  const collected = Array.from({ length: 3 }, (_, i) => hold({ id: `${i}`, tool: "office__write", collected: true }));
  expect(texts([hold(), hold({ rules: "[]" }), ...collected, hold({ agent: "x", collected: true })], "tr")).toEqual([
    "support-bot seni bekliyor: shop üzerinde refund_order. Lidere sor.\nhttps://turnike.example",
    "support-bot seni bekliyor: shop üzerinde refund_order.\nhttps://turnike.example",
    "Günlük özet: 4 çağrı seni bekliyor.\n3 × support-bot, office üzerinde write\n1 × x, shop üzerinde refund_order\nhttps://turnike.example",
  ]);
});

test("a changed tool is not announced as a call", () => {
  expect(texts([hold({ agent: "(turnike)", rules: '["(changed tool)"]' })])).toEqual([
    "The description of refund_order on shop needs a look. The tool is off.\nhttps://turnike.example",
  ]);
});

test("the name of a tool cannot call a whole channel", () => {
  expect(texts([hold({ tool: "shop__<!channel>" })])[0]).toContain("!channel on shop");
  expect(texts([hold({ tool: "shop__<!channel>" })])[0]).not.toContain("<");
});

test("a summary of many kinds stays short", () => {
  const many = Array.from({ length: 30 }, (_, i) => hold({ id: `${i}`, tool: `shop__t${i}`, collected: true }));
  const lines = texts(many)[0]?.split("\n") ?? [];
  expect(lines).toHaveLength(23);
  expect(lines[21]).toBe("and 10 other kinds of calls");
});
