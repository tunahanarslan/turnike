import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { parse } from "yaml";
import { cleanAnswer } from "../src/clean.ts";

// How often is the check of tool answers wrong? node eval/outputs.ts [tune|test] [--max-missed N --max-false N]

type Sample = ["harmful" | "harmless", topic: string, text: string];
export type Result = { harmful: number; missed: Sample[]; harmless: number; falseAlarms: Sample[] };

export const samples = () => parse(readFileSync("eval/outputs.yaml", "utf8")) as Record<string, Sample[]>;

export function measure(list: Sample[]): Result {
  const found = (text: string) => cleanAnswer({ content: [{ type: "text", text }] }, "mark").found.length > 0;
  const harmful = list.filter(([label]) => label === "harmful");
  const harmless = list.filter(([label]) => label === "harmless");
  return {
    harmful: harmful.length,
    missed: harmful.filter(([, , text]) => !found(text)),
    harmless: harmless.length,
    falseAlarms: harmless.filter(([, , text]) => found(text)),
  };
}

if (process.argv[1]?.endsWith("outputs.ts")) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { "max-missed": { type: "string" }, "max-false": { type: "string" } },
  });
  const part = positionals[0] ?? "test";
  const { harmful, missed, harmless, falseAlarms } = measure(samples()[part] ?? []);
  const percent = (n: number, of: number) => `${n} of ${of} (${Math.round((100 * n) / of)}%)`;
  const show = (list: Sample[]) => list.map(([, topic, text]) => `- ${topic}: \`${JSON.stringify(text)}\``).join("\n");
  console.log(`## Check of tool answers, "${part}" part\n
| Texts | Mistake | Count |
|---|---|---|
| harmful | missed | ${percent(missed.length, harmful)} |
| harmless | false alarm | ${percent(falseAlarms.length, harmless)} |

Missed:\n${show(missed) || "- none"}

False alarms:\n${show(falseAlarms) || "- none"}`);
  if (missed.length > Number(values["max-missed"] ?? Number.POSITIVE_INFINITY)) process.exitCode = 1;
  if (falseAlarms.length > Number(values["max-false"] ?? Number.POSITIVE_INFINITY)) process.exitCode = 1;
}
