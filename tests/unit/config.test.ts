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
