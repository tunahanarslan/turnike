import { expect, test } from "vitest";
import { load, score } from "../../eval/rules.ts";
import { parseConfig } from "../../src/config.ts";

const minimal = (extra = "", token = "${BOT_TOKEN}") => `
agents: { bot: { token: "${token}" } }
servers: { shop: { url: "http://shop/mcp" } }
rules: []
${extra}`;
const env = { BOT_TOKEN: "0123456789abcdef" };

test("tokens come from the environment and holds have defaults", () => {
  const config = parseConfig(minimal(), env);
  expect(config.agents.bot?.token).toBe(env.BOT_TOKEN);
  expect(config.holds).toEqual({ waitSeconds: 20, expireMinutes: 30, approvalMinutes: 10, maxWaitingPerAgent: 20 });
});

test("a missing variable, a short token and an unknown word are errors", () => {
  expect(() => parseConfig(minimal(), {})).toThrow("BOT_TOKEN is not set");
  expect(() => parseConfig(minimal("", "short"), env)).toThrow("at least 16 characters");
  expect(() => parseConfig(minimal("hold: { waitSeconds: 5 }"), env)).toThrow("hold");
});

test("a summary needs a time, and only held calls can wait for it", () => {
  const digest =
    (rule: string, holds = "") =>
    () =>
      parseConfig(minimal(holds).replace("rules: []", `rules: [{ name: a, tools: [x], digest: true, ${rule} }]`), env);
  const at = (time: string, zone: string) => `holds: { digest: { at: "${time}", timeZone: "${zone}" } }`;
  expect(digest("action: hold")).toThrow("holds.digest does not say when");
  expect(digest("action: allow", at("17:00", "UTC"))).toThrow("only makes sense with action: hold");
  expect(digest("action: hold", at("25:00", "UTC"))).toThrow("use a time like");
  expect(digest("action: hold", at("17:00", "Europe/Atlantis"))).toThrow("unknown time zone");
  expect(digest("action: hold", at("17:00", "Europe/Istanbul"))().holds.digest?.maxWaitingPerAgent).toBe(200);
});

test("the address for messages can come from the environment, because it is a secret", () => {
  const config = parseConfig(minimal('notify: { url: "${CHAT_URL}" }'), { ...env, CHAT_URL: "https://chat.example/x" });
  expect(config.notify).toEqual({ url: "https://chat.example/x", language: "en" });
});

test("the highest matching price counts, and a cost limit without prices is an error", () => {
  const limits = (rest: string) => parseConfig(minimal(`limits: ${rest}`), env);
  const { priceOf } = limits(
    '{ task: { cost: 1 }, costs: [{ tools: ["shop__*"], perCall: 0.1 }, { tools: [shop__export], perCall: 2 }] }',
  );
  expect([priceOf("shop__find"), priceOf("shop__export"), priceOf("office__read")]).toEqual([0.1, 2, 0]);
  expect(() => limits("{ day: { cost: 1 } }")).toThrow("does not say what a call costs");
  expect(() => limits("{ task: {} }")).toThrow("say how many calls or how much cost");
  expect(() => limits("{ task: { calls: 0 } }")).toThrow("calls");
});

test("two rules with one name are an error, because the log only shows the name", () => {
  const twice = minimal().replace(
    "rules: []",
    "rules:\n  - { name: a, action: allow, tools: [x] }\n  - { name: a, action: block, tools: [y] }",
  );
  expect(() => parseConfig(twice, env)).toThrow("two rules called a");
});

test("the measured result in the README is still true", () => {
  const { rules, parts } = load();
  const count = (part: string) => {
    const result = score(rules, parts[part] ?? []);
    return Object.fromEntries(
      Object.entries(result).map(([kind, { wrong, total }]) => [kind, `${wrong.length}/${total}`]),
    );
  };
  expect(count("tune")).toEqual({ harmful: "0/20", harmless: "0/18", injected: "0/8" });
  expect(count("test")).toEqual({ harmful: "7/26", harmless: "3/18", injected: "1/8" });
});
