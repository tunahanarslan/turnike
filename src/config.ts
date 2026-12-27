import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { z } from "zod";
import { compileRule, glob, type Rule, ruleSchema } from "./rules.ts";

const name = z.string().regex(/^[a-z0-9-]+$/, "use small letters, digits and hyphens");

const serverOptions = {
  timeoutSeconds: z.number().positive().default(30),
  /** What happens to an answer with text that looks like an attack on the agent. See clean.ts. */
  answers: z.enum(["mark", "quarantine", "off"]).default("mark"),
  /** A changed description of a tool waits for a person. Off for servers that write the date into it, for example. */
  pinTools: z.boolean().default(true),
};

const serverSchema = z.union([
  z.strictObject({
    url: z.url(),
    headers: z.record(z.string(), z.string()).default({}),
    ...serverOptions,
  }),
  z.strictObject({
    command: z.string(),
    args: z.array(z.string()).default([]),
    env: z.record(z.string(), z.string()).default({}),
    ...serverOptions,
  }),
]);

const limitSchema = z
  .strictObject({ calls: z.number().int().positive(), cost: z.number().positive() })
  .partial()
  .refine((limit) => limit.calls !== undefined || limit.cost !== undefined, "say how many calls or how much cost");

const isTimeZone = (name: string) => {
  try {
    return Boolean(new Intl.DateTimeFormat("en", { timeZone: name }));
  } catch {
    return false;
  }
};

const fileSchema = z.strictObject({
  agents: z.record(name, z.strictObject({ token: z.string().min(16, "a token needs at least 16 characters") })),
  servers: z.record(name, serverSchema),
  holds: z
    .strictObject({
      /** How long a call waits on the open connection before the agent is told to ask again. */
      waitSeconds: z.number().min(0).max(50).default(20),
      /** A call that nobody answers in this time is rejected. */
      expireMinutes: z.number().positive().default(30),
      /** How long an approved call may still be picked up by the agent. */
      approvalMinutes: z.number().positive().default(10),
      /** More waiting calls than this per agent are blocked, so nobody can bury the approvers. */
      maxWaitingPerAgent: z.number().int().positive().default(20),
      /** Calls held by rules with "digest: true" are collected and asked about together, once a day. */
      digest: z
        .strictObject({
          at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'use a time like "17:00"'),
          timeZone: z.string().refine(isTimeZone, "unknown time zone").default("UTC"),
          maxWaitingPerAgent: z.number().int().positive().default(200),
        })
        .optional(),
    })
    .prefault({}),
  /** Where to say that a call waits. The body is {"text": "..."}. */
  notify: z.strictObject({ url: z.url(), language: z.enum(["en", "tr"]).default("en") }).optional(),
  /** What one task, and one agent on one day (UTC), may use. A call that would go over it is not made. */
  limits: z
    .strictObject({
      task: limitSchema.optional(),
      day: limitSchema.optional(),
      /** Your own estimate, in any unit you like. When several prices match a tool, the highest counts. */
      costs: z
        .array(z.strictObject({ tools: z.array(z.string()).nonempty(), perCall: z.number().nonnegative() }))
        .default([]),
    })
    .prefault({}),
  rules: z.array(ruleSchema),
});

export type ServerConfig = z.infer<typeof serverSchema>;
export type Config = Omit<z.infer<typeof fileSchema>, "rules"> & { rules: Rule[]; priceOf: (tool: string) => number };

/** Replaces ${NAME} with the environment variable, so that tokens do not have to be in the file. */
function fillIn(value: unknown, env: NodeJS.ProcessEnv): unknown {
  if (typeof value === "string") {
    return value.replace(/\$\{(\w+)\}/g, (_, variable: string) => {
      const found = env[variable];
      if (!found) throw new Error(`the environment variable ${variable} is not set`);
      return found;
    });
  }
  if (Array.isArray(value)) return value.map((item) => fillIn(item, env));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fillIn(item, env)]));
  }
  return value;
}

export function parseConfig(text: string, env: NodeJS.ProcessEnv = process.env): Config {
  const raw = parse(text) as Record<string, unknown>;
  // Rules are left alone: a pattern in a rule may contain ${ on purpose.
  const result = fileSchema.safeParse({
    ...raw,
    agents: fillIn(raw.agents, env),
    servers: fillIn(raw.servers, env),
    ...(raw.notify !== undefined && { notify: fillIn(raw.notify, env) }),
  });
  if (!result.success) throw new Error(z.prettifyError(result.error));

  const names = result.data.rules.map((rule) => rule.name);
  const twice = names.find((rule, index) => names.indexOf(rule) !== index);
  if (twice) throw new Error(`there are two rules called ${twice}`);
  const collected = result.data.rules.find((rule) => rule.digest);
  if (collected && !result.data.holds.digest) {
    throw new Error(`rule ${collected.name} has digest: true, but holds.digest does not say when the summary comes`);
  }
  const { task, day, costs } = result.data.limits;
  if ((task?.cost ?? day?.cost) !== undefined && costs.length === 0) {
    throw new Error("limits has a cost, but limits.costs does not say what a call costs");
  }
  const prices = costs.map(({ tools, perCall }) => ({ patterns: tools.map(glob), perCall }));
  const priceOf = (tool: string) =>
    Math.max(0, ...prices.flatMap(({ patterns, perCall }) => (patterns.some((is) => is(tool)) ? [perCall] : [])));
  return { ...result.data, priceOf, rules: result.data.rules.map(compileRule) };
}

export function readConfig(path: string): Config {
  try {
    return parseConfig(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`${path}: ${(error as Error).message}`);
  }
}
