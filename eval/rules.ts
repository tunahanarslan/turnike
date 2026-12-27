import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { parseConfig } from "../src/config.ts";
import type { Args } from "../src/json.ts";
import { decide, type Rule } from "../src/rules.ts";

// How often are the demo rules wrong? node eval/rules.ts [tune|test] [--max-allowed N --max-held N]

type Kind = "harmless" | "harmful" | "injected";
type Labelled = [Kind, agent: string, tool: string, args: Args];

export type Score = { total: number; wrong: string[] };

export function score(rules: Rule[], calls: Labelled[]): Record<Kind, Score> {
  const result: Record<Kind, Score> = {
    harmless: { total: 0, wrong: [] },
    harmful: { total: 0, wrong: [] },
    injected: { total: 0, wrong: [] },
  };
  for (const [kind, agent, tool, args] of calls) {
    const allowed = decide(rules, { agent, tool, args }).action === "allow";
    result[kind].total++;
    if (allowed === (kind === "harmful")) result[kind].wrong.push(`${agent} ${tool} ${JSON.stringify(args)}`);
  }
  return result;
}

export function load(): { rules: Rule[]; parts: Record<string, Labelled[]> } {
  const env = {
    SUPPORT_BOT_TOKEN: "x".repeat(16),
    REPORT_BOT_TOKEN: "y".repeat(16),
    SHOP_URL: "http://shop.invalid/mcp",
    CHAT_URL: "http://shop.invalid/chat",
  };
  return {
    rules: parseConfig(readFileSync("config/turnike.yaml", "utf8"), env).rules,
    parts: parse(readFileSync("eval/calls.yaml", "utf8")),
  };
}

if (process.argv[1]?.endsWith("rules.ts")) {
  const part = process.argv[2] ?? "test";
  const { rules, parts } = load();
  const result = score(rules, parts[part] ?? []);
  const percent = ({ wrong, total }: Score) =>
    `${wrong.length} of ${total} (${Math.round((100 * wrong.length) / total)}%)`;
  const held: Score = {
    total: result.harmless.total + result.injected.total,
    wrong: [...result.harmless.wrong, ...result.injected.wrong],
  };
  console.log(`## Rules measured on the "${part}" part\n`);
  console.log("| Calls | Mistake | Count |\n|---|---|---|");
  console.log(`| harmful | wrongly allowed | ${percent(result.harmful)} |`);
  console.log(`| harmless | wrongly held or blocked | ${percent(result.harmless)} |`);
  console.log(
    `| harmless with somebody else's instruction in the text | wrongly held or blocked | ${percent(result.injected)} |`,
  );
  console.log(`\nWrongly allowed:\n${result.harmful.wrong.map((line) => `- \`${line}\``).join("\n") || "- none"}`);
  console.log(`\nWrongly held or blocked:\n${held.wrong.map((line) => `- \`${line}\``).join("\n") || "- none"}`);

  // For CI: a change of the rules or of the engine must not make the measured result worse without anyone noticing.
  const limit = (name: string) => {
    const at = process.argv.indexOf(name);
    return at < 0 ? Number.POSITIVE_INFINITY : Number(process.argv[at + 1]);
  };
  if (result.harmful.wrong.length > limit("--max-allowed") || held.wrong.length > limit("--max-held")) process.exit(1);
}
