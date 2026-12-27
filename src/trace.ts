import { z } from "zod";
import type { Db } from "./db.ts";
import type { Args, Json } from "./json.ts";
import type { Entry } from "./log.ts";
import { compileRule, conditionSchema, glob } from "./rules.ts";

// A trace is what an agent did in one task: its tool calls, in order, taken from the log.
// Comparing it with the calls that were expected shows whether a change to a prompt or a model changed the behaviour.

const OUTCOMES = ["made", "blocked", "rejected", "waiting", "unknown"] as const;
export const traceSchema = z.array(
  z.strictObject({
    tool: z.string(),
    /** Masked, like everything in the log. */
    args: z.record(z.string(), z.json()),
    outcome: z.enum(OUTCOMES),
  }),
);
export type Trace = z.infer<typeof traceSchema>;
type Made = Trace[number];

export const expectedSchema = z.strictObject({
  steps: z
    .array(
      z.strictObject({
        tool: z.string(),
        /** The same conditions as in a rule. Arguments that are not named here can be anything. */
        when: z.record(z.string(), conditionSchema).default({}),
        onlyArgs: z.array(z.string()).optional(),
        outcome: z.enum(OUTCOMES).default("made"),
        optional: z.boolean().default(false),
      }),
    )
    .nonempty(),
  /** Calls that may come at any place and any number of times, for example reading. */
  ignore: z.array(z.string()).default([]),
});
export type Expected = z.infer<typeof expectedSchema>;
type Step = Expected["steps"][number];

export type Difference =
  | { kind: "ok"; step: Step; call: Made }
  | { kind: "different"; step: Step; call: Made; why: string[] }
  | { kind: "missing"; step: Step }
  | { kind: "wrong place"; step: Step; call: Made }
  | { kind: "extra"; call: Made };

const outcomeOf = (entries: Entry[]): Made["outcome"] => {
  const events = new Set(entries.map((entry) => entry.event));
  if (events.has("finished")) return "made";
  if (events.has("allowed") || events.has("released")) return "unknown";
  if (events.has("blocked")) return "blocked";
  return events.has("rejected") || events.has("expired") ? "rejected" : "waiting";
};

/** What a task did, from the log. A call that waited and was asked again is one call. */
export async function traceOf(db: Db, task: string, agent?: string): Promise<Trace> {
  const { rows } = await db.query<{ entry: string }>(
    `SELECT entry FROM log
      WHERE entry::jsonb->>'call' IN (SELECT entry::jsonb->>'call' FROM log WHERE entry::jsonb->>'task' = $1)
        AND ($2::text IS NULL OR entry::jsonb->>'agent' = $2)
      ORDER BY seq`,
    [task, agent ?? null],
  );
  const calls = new Map<string, Entry[]>();
  for (const row of rows) {
    const entry = JSON.parse(row.entry) as Entry;
    calls.set(entry.call, [...(calls.get(entry.call) ?? []), entry]);
  }
  return [...calls.values()].map((entries) => ({
    tool: entries[0]?.tool ?? "",
    args: (entries.find((entry) => entry.args !== undefined)?.args ?? {}) as Args,
    outcome: outcomeOf(entries),
  }));
}

/** Why a call is not the one that was expected. Empty when it is. */
function reasons(step: Step, { tool, args, outcome }: Made): string[] {
  const meets = (part: Pick<Partial<Step>, "when" | "onlyArgs">) =>
    compileRule({
      name: "step",
      action: "allow",
      agents: ["*"],
      tools: [step.tool],
      when: {},
      digest: false,
      ...part,
    }).test({ agent: "", tool, args: args as Args });
  const show = (value: Json | undefined) => (value === undefined ? "nothing" : JSON.stringify(value));
  return [
    ...Object.entries(step.when).flatMap(([path, condition]) =>
      meets({ when: { [path]: condition } })
        ? []
        : [`${path} is ${show((args as Args)[path])}, expected ${JSON.stringify(condition)}`],
    ),
    ...(meets(step.onlyArgs ? { onlyArgs: step.onlyArgs } : {})
      ? []
      : [`there are more arguments than ${step.onlyArgs}`]),
    ...(outcome === step.outcome ? [] : [`it was ${outcome}, expected ${step.outcome}`]),
  ];
}

/**
 * Puts the steps and the calls next to each other with as few differences as possible, like a diff of two texts.
 * Without that, one missing call at the start would make every later call look wrong.
 */
export function compare(expected: Expected, trace: Trace): Difference[] {
  const { steps } = expected;
  const ignored = expected.ignore.map(glob);
  const sameTool = steps.map((step) => glob(step.tool));
  const why = steps.map((step, i) => trace.map((call) => (sameTool[i]?.(call.tool) ? reasons(step, call) : null)));
  const skipStep = (i: number) => (steps[i]?.optional ? 0 : 1);
  const skipCall = (j: number) => (ignored.some((matches) => matches(trace[j]?.tool ?? "")) ? 0 : 1);
  const pair = (i: number, j: number) => {
    const found = why[i]?.[j];
    return found ? Math.min(found.length, 1) : Number.POSITIVE_INFINITY;
  };

  // cost[i][j]: the fewest differences between the steps from i on and the calls from j on.
  const cost = Array.from({ length: steps.length + 1 }, () => new Array<number>(trace.length + 1).fill(0));
  const at = (i: number, j: number) => cost[i]?.[j] ?? Number.POSITIVE_INFINITY;
  for (let i = steps.length; i >= 0; i--) {
    for (let j = trace.length; j >= 0; j--) {
      if (i === steps.length && j === trace.length) continue;
      const row = cost[i] as number[];
      row[j] = Math.min(
        i < steps.length && j < trace.length ? pair(i, j) + at(i + 1, j + 1) : Number.POSITIVE_INFINITY,
        i < steps.length ? skipStep(i) + at(i + 1, j) : Number.POSITIVE_INFINITY,
        j < trace.length ? skipCall(j) + at(i, j + 1) : Number.POSITIVE_INFINITY,
      );
    }
  }

  const result: Difference[] = [];
  let i = 0;
  let j = 0;
  while (i < steps.length || j < trace.length) {
    const step = steps[i];
    const call = trace[j];
    if (step && call && at(i, j) === pair(i, j) + at(i + 1, j + 1)) {
      const found = why[i]?.[j] ?? [];
      result.push(found.length === 0 ? { kind: "ok", step, call } : { kind: "different", step, call, why: found });
      i++;
      j++;
    } else if (step && at(i, j) === skipStep(i) + at(i + 1, j)) {
      if (!step.optional) result.push({ kind: "missing", step });
      i++;
    } else if (call) {
      if (skipCall(j) > 0) result.push({ kind: "extra", call });
      j++;
    }
  }

  // A step that is missing here and came somewhere else is one difference, not two.
  const taken = new Set<Difference>();
  const named = result.map((one): Difference => {
    if (one.kind !== "missing") return one;
    const fits = (call: Made) => glob(one.step.tool)(call.tool) && reasons(one.step, call).length === 0;
    const other = result.find((other) => other.kind === "extra" && !taken.has(other) && fits(other.call));
    if (other?.kind !== "extra") return one;
    taken.add(other);
    return { kind: "wrong place", step: one.step, call: other.call };
  });
  return named.filter((one) => !taken.has(one));
}

function line(one: Difference): string {
  switch (one.kind) {
    case "ok":
      return `  ok           ${one.call.tool}`;
    case "different":
      return `! different    ${one.call.tool}: ${one.why.join("; ")}`;
    case "missing":
      return `! missing      ${one.step.tool} ${JSON.stringify(one.step.when)}`;
    case "wrong place":
      return `! wrong place  ${one.call.tool} was called, but not here`;
    case "extra":
      return `! extra        ${one.call.tool} ${JSON.stringify(one.call.args)}, ${one.call.outcome}`;
  }
}

/** One line per step or call, and one line for the whole. */
export function describe(differences: Difference[]): string {
  const wrong = differences.filter((one) => one.kind !== "ok").length;
  return [...differences.map(line), wrong === 0 ? "The trace is as expected." : `Differences: ${wrong}.`].join("\n");
}
