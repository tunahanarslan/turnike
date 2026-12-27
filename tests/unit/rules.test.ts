import { describe, expect, test } from "vitest";
import type { Args } from "../../src/json.ts";
import { alwaysBlocked, compileRule, decide, type Rule, ruleSchema } from "../../src/rules.ts";

const rule = (input: object): Rule =>
  compileRule(ruleSchema.parse({ name: "r", action: "allow", tools: ["*"], ...input }));
const action = (rules: Rule[], args: Args = {}, tool = "shop__pay", agent = "bot") =>
  decide(rules, { agent, tool, args }).action;
/** Does an allow rule with this condition on `x` allow the call? */
const meets = (condition: object, args: Args) => action([rule({ when: { x: condition } })], args) === "allow";

describe("which rule wins", () => {
  test("no rule means a person decides", () => expect(action([])).toBe("hold"));

  test("the strictest rule wins, in any order", () => {
    const allow = rule({ name: "a" });
    const hold = rule({ name: "h", action: "hold" });
    const block = rule({ name: "b", action: "block" });
    expect(action([allow, hold, block])).toBe("block");
    expect(action([block, hold, allow])).toBe("block");
    expect(action([allow, hold])).toBe("hold");
    expect(action([hold, allow])).toBe("hold");
    expect(decide([allow, block], { agent: "x", tool: "y", args: {} }).rules).toEqual([block]);
  });

  test("agents and tools are matched as a whole, only the star is special", () => {
    const rules = [rule({ agents: ["support-*"], tools: ["shop__get_*", "a.c"] })];
    expect(action(rules, {}, "shop__get_order", "support-bot")).toBe("allow");
    expect(action(rules, {}, "my-shop__get_order", "support-bot")).toBe("hold");
    expect(action(rules, {}, "shop__get_order", "other-support-bot")).toBe("hold");
    expect(action(rules, {}, "abc", "support-bot")).toBe("hold");
  });
});

describe("conditions", () => {
  test("numbers", () => {
    expect(meets({ max: 50 }, { x: 50 })).toBe(true);
    expect(meets({ max: 50 }, { x: 50.01 })).toBe(false);
    expect(meets({ min: 1, max: 50 }, { x: -5 })).toBe(false);
  });

  test("a value of the wrong type never meets a condition", () => {
    expect(meets({ max: 50 }, { x: "50" })).toBe(false);
    expect(meets({ max: 50 }, { x: [50] })).toBe(false);
    expect(meets({ max: 50 }, { x: null })).toBe(false);
    expect(meets({ matches: "." }, { x: 5 })).toBe(false);
    expect(meets({ notMatches: "drop" }, { x: ["DROP TABLE"] })).toBe(false);
    expect(meets({ maxLength: 5 }, { x: ["a long text in a list"] })).toBe(false);
  });

  test("a missing argument does not meet a condition, unless the rule says it is optional", () => {
    expect(meets({ max: 50 }, {})).toBe(false);
    expect(meets({ max: 50, optional: true }, {})).toBe(true);
    expect(meets({ max: 50, optional: true }, { x: 51 })).toBe(false);
    expect(meets({ present: false }, {})).toBe(true);
    expect(meets({ present: false }, { x: null })).toBe(false);
    expect(meets({ present: true }, { x: null })).toBe(true);
  });

  test("is, in, matches", () => {
    expect(meets({ is: "TRY" }, { x: "TRY" })).toBe(true);
    expect(meets({ is: "TRY" }, { x: "try" })).toBe(false);
    expect(meets({ is: false }, { x: false })).toBe(true);
    expect(meets({ in: ["a", 1] }, { x: 1 })).toBe(true);
    expect(meets({ in: ["a", 1] }, { x: "1" })).toBe(false);
    expect(meets({ matches: "^select" }, { x: "SELECT 1" })).toBe(true);
  });

  test("a path goes into nested arguments, but not into what every object has", () => {
    const nested = [rule({ when: { "to.country": { is: "TR" } } })];
    expect(action(nested, { to: { country: "TR" } })).toBe("allow");
    expect(action(nested, { to: "TR" })).toBe("hold");
    expect(action([rule({ when: { constructor: { present: true } } })], {})).toBe("hold");
  });

  test("* looks at every text, also in lists, objects and names", () => {
    const block = [rule({ name: "b", action: "block", when: { "*": { matches: "secret" } } }), rule({})];
    expect(action(block, { a: { b: ["x", "a SECRET"] } })).toBe("block");
    expect(action(block, { secret_name: 1 })).toBe("block");
    expect(action(block, { a: "fine" })).toBe("allow");
    expect(action([rule({ when: { "*": { notMatches: "secret" } } })], { a: ["secret"] })).toBe("hold");
  });

  test("onlyArgs stops arguments nobody thought of", () => {
    const rules = [rule({ onlyArgs: ["to", "body"] })];
    expect(action(rules, { to: "a", body: "b" })).toBe("allow");
    expect(action(rules, { to: "a", body: "b", bcc: "c" })).toBe("hold");
  });
});

describe("mistakes in the file are found at the start", () => {
  test("a broken pattern names the rule and the argument", () => {
    expect(() => rule({ name: "broken", when: { x: { matches: "(" } } })).toThrow("rule broken, argument x");
  });
  test("a daily limit on a hold rule", () => {
    expect(() => rule({ action: "hold", perDay: 3 })).toThrow("perDay");
  });
  test("a word that does not exist", () => {
    expect(
      ruleSchema.safeParse({ name: "r", action: "allow", tools: ["*"], when: { x: { maximum: 5 } } }).success,
    ).toBe(false);
    expect(ruleSchema.safeParse({ name: "r", action: "alow", tools: ["*"] }).success).toBe(false);
  });
});

test("only tools that are blocked for every argument are hidden", () => {
  const always = rule({ action: "block", tools: ["shop__*"], agents: ["bot"] });
  const sometimes = rule({ action: "block", tools: ["shop__*"], when: { x: { is: 1 } } });
  expect(alwaysBlocked([always], "bot", "shop__pay")).toBe(true);
  expect(alwaysBlocked([always], "other", "shop__pay")).toBe(false);
  expect(alwaysBlocked([sometimes], "bot", "shop__pay")).toBe(false);
});
