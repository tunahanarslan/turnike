import { z } from "zod";
import { type Args, isObject, type Json } from "./json.ts";

/** What a condition can ask of one argument. Everything listed must be true. */
export const conditionSchema = z
  .strictObject({
    is: z.union([z.string(), z.number(), z.boolean()]),
    in: z.array(z.union([z.string(), z.number(), z.boolean()])).nonempty(),
    min: z.number(),
    max: z.number(),
    matches: z.string(),
    notMatches: z.string(),
    maxLength: z.number().int().positive(),
    present: z.boolean(),
    optional: z.boolean(),
  })
  .partial();

export const ruleSchema = z.strictObject({
  name: z.string().regex(/^[a-z0-9-]+$/, "use small letters, digits and hyphens"),
  action: z.enum(["allow", "hold", "block"]),
  agents: z.array(z.string()).nonempty().default(["*"]),
  tools: z.array(z.string()).nonempty(),
  when: z.record(z.string(), conditionSchema).default({}),
  /** The rule only counts when the call has no other arguments than these. */
  onlyArgs: z.array(z.string()).optional(),
  /** Only for allow: more calls than this per day and agent are held. */
  perDay: z.number().int().positive().optional(),
  /** Only for hold: low risk, so it can wait for the daily summary. Without this, a person is asked at once. */
  digest: z.boolean().default(false),
  reason: z.union([z.string(), z.strictObject({ en: z.string(), tr: z.string() })]).optional(),
});

type Condition = z.infer<typeof conditionSchema>;
type RuleInput = z.infer<typeof ruleSchema>;
export type Reason = { en: string; tr: string };

export type Rule = Omit<RuleInput, "reason"> & {
  reason: Reason | null;
  test: (call: Call) => boolean;
};

/** One tool call, before it is forwarded. `tool` is "server__tool". */
export type Call = { agent: string; tool: string; args: Args };

export type Decision = {
  action: "allow" | "hold" | "block";
  /** The rules that led to this action. Empty when no rule matched. */
  rules: Rule[];
};

/** "shop__get_*" matches every tool of shop that starts with get_. The star is the only special character. */
export function glob(pattern: string): (text: string) => boolean {
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[\\^$.|?+()[\]{}]/g, "\\$&"))
    .join(".*");
  const regex = new RegExp(`^${source}$`, "s");
  return (text) => regex.test(text);
}

function strings(value: Json): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (isObject(value)) return Object.entries(value).flatMap(([key, item]) => [key, ...strings(item)]);
  return [];
}

function find(args: Args, path: string): Json | undefined {
  let value: Json | undefined = args;
  for (const part of path.split(".")) {
    if (!isObject(value) || !Object.hasOwn(value, part)) return undefined;
    value = value[part];
  }
  return value;
}

function compile(path: string, condition: Condition): (args: Args) => boolean {
  const matches = condition.matches === undefined ? null : new RegExp(condition.matches, "iu");
  const notMatches = condition.notMatches === undefined ? null : new RegExp(condition.notMatches, "iu");

  if (path === "*") {
    // Every text anywhere in the arguments, nested ones and names included.
    return (args) => {
      const all = strings(args);
      if (matches && !all.some((text) => matches.test(text))) return false;
      if (notMatches && all.some((text) => notMatches.test(text))) return false;
      return true;
    };
  }

  return (args) => {
    const value = find(args, path);
    if (condition.present !== undefined && (value !== undefined) !== condition.present) return false;
    if (value === undefined) return condition.optional === true || condition.present === false;
    // A value of the wrong type never meets a condition. "50" is not a number up to 50.
    if (condition.is !== undefined && value !== condition.is) return false;
    if (condition.in && !condition.in.includes(value as string)) return false;
    if (condition.min !== undefined && !(typeof value === "number" && value >= condition.min)) return false;
    if (condition.max !== undefined && !(typeof value === "number" && value <= condition.max)) return false;
    if (matches && !(typeof value === "string" && matches.test(value))) return false;
    if (notMatches && !(typeof value === "string" && !notMatches.test(value))) return false;
    if (condition.maxLength !== undefined && !(typeof value === "string" && value.length <= condition.maxLength)) {
      return false;
    }
    return true;
  };
}

export function compileRule(input: RuleInput): Rule {
  if (input.perDay !== undefined && input.action !== "allow") {
    throw new Error(`rule ${input.name}: perDay only makes sense with action: allow`);
  }
  if (input.digest && input.action !== "hold") {
    throw new Error(`rule ${input.name}: digest only makes sense with action: hold`);
  }
  const agents = input.agents.map(glob);
  const tools = input.tools.map(glob);
  const conditions = Object.entries(input.when).map(([path, condition]) => {
    try {
      return compile(path, condition);
    } catch (error) {
      throw new Error(`rule ${input.name}, argument ${path}: ${(error as Error).message}`);
    }
  });
  const reason = typeof input.reason === "string" ? { en: input.reason, tr: input.reason } : (input.reason ?? null);
  return {
    ...input,
    reason,
    test: ({ agent, tool, args }) =>
      agents.some((matches) => matches(agent)) &&
      tools.some((matches) => matches(tool)) &&
      (!input.onlyArgs || Object.keys(args).every((name) => input.onlyArgs?.includes(name))) &&
      conditions.every((holds) => holds(args)),
  };
}

/**
 * The strictest matching rule wins: block, then hold, then allow. So the order in the file never matters,
 * and adding an allow rule can never open something that another rule blocks. No match means hold.
 */
export function decide(rules: Rule[], call: Call): Decision {
  const matching = rules.filter((rule) => rule.test(call));
  for (const action of ["block", "hold", "allow"] as const) {
    const strictest = matching.filter((rule) => rule.action === action);
    if (strictest.length > 0) return { action, rules: strictest };
  }
  return { action: "hold", rules: [] };
}

/** A held call waits for the daily summary only when every rule that holds it says so. A call no rule knows never does. */
export const canWait = ({ action, rules }: Decision): boolean =>
  action === "hold" && rules.length > 0 && rules.every((rule) => rule.digest);

/** True when this agent can never use the tool, whatever the arguments are. Such tools are not listed. */
export function alwaysBlocked(rules: Rule[], agent: string, tool: string): boolean {
  return rules.some(
    (rule) =>
      rule.action === "block" &&
      Object.keys(rule.when).length === 0 &&
      !rule.onlyArgs &&
      rule.test({ agent, tool, args: {} }),
  );
}
