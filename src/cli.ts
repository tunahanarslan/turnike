import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { parse } from "yaml";
import { z } from "zod";
import { readConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { configPath, databaseUrl, logKeyFromEnv } from "./env.ts";
import type { Args } from "./json.ts";
import { verify } from "./log.ts";
import { entriesBetween, summarize, toCsv } from "./report.ts";
import { decide } from "./rules.ts";
import { compare, describe, expectedSchema, traceOf, traceSchema } from "./trace.ts";

const USAGE = `turnike verify [--head SEQ:HASH]            check that nobody changed the log
turnike report [--from DATE] [--to DATE] [--lang en|tr]   who did what and who approved it, as CSV
turnike try --agent NAME --tool SERVER__TOOL --args JSON  what the rules say about a call, without making it
turnike trace --task NAME [--agent NAME]          the tool calls of one task, as JSON
turnike compare EXPECTED.yaml TRACE.json          exit code 1 when the calls are not the expected ones`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    head: { type: "string" },
    from: { type: "string", default: "0000" },
    to: { type: "string", default: "9999" },
    lang: { type: "string", default: "en" },
    agent: { type: "string" },
    task: { type: "string" },
    tool: { type: "string", default: "" },
    args: { type: "string", default: "{}" },
  },
});

async function main(): Promise<number> {
  switch (positionals[0]) {
    case "verify": {
      const [seq, hash] = values.head?.split(":") ?? [];
      const db = openDb(databaseUrl());
      const result = await verify(db, logKeyFromEnv(), seq && hash ? { seq: Number(seq), hash } : undefined);
      await db.end();
      if (!result.ok) {
        console.log(`BROKEN: ${result.problem}. The ${result.entries} entries before it are intact.`);
        return 1;
      }
      console.log(`OK: ${result.entries} entries, nothing was changed.`);
      if (result.head) console.log(`Head: ${result.head.seq}:${result.head.hash}`);
      console.log(
        "Keep the head somewhere else. With --head, a later check also sees if entries at the end are missing.",
      );
      return 0;
    }
    case "report": {
      const db = openDb(databaseUrl());
      const entries = await entriesBetween(db, values.from, values.to);
      await db.end();
      process.stdout.write(toCsv(summarize(entries), values.lang === "tr" ? "tr" : "en"));
      return 0;
    }
    case "try": {
      const { rules } = readConfig(configPath());
      const decision = decide(rules, {
        agent: values.agent ?? "",
        tool: values.tool,
        args: JSON.parse(values.args) as Args,
      });
      const names = decision.rules.map((rule) => rule.name).join(", ");
      console.log(`${decision.action}: ${names || "no rule matches, so a person decides"}`);
      return 0;
    }
    case "trace": {
      if (!values.task) throw new Error("say which task, with --task");
      const db = openDb(databaseUrl());
      const trace = await traceOf(db, values.task, values.agent);
      await db.end();
      console.log(JSON.stringify(trace, null, 2));
      return 0;
    }
    case "compare": {
      const [, expectedPath = "", tracePath = ""] = positionals;
      const expected = expectedSchema.parse(parse(readFileSync(expectedPath, "utf8")));
      const trace = traceSchema.parse(JSON.parse(readFileSync(tracePath, "utf8")));
      // Usually the agent did not send its task name. A check that then says "as expected" would be worse than none.
      if (trace.length === 0) throw new Error("the trace is empty");
      const differences = compare(expected, trace);
      console.log(describe(differences));
      return differences.every((one) => one.kind === "ok") ? 0 : 1;
    }
    default:
      console.log(USAGE);
      return positionals[0] ? 1 : 0;
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  // 1 means that a check found something. 2 means that there was no check.
  console.error(`turnike: ${error instanceof z.ZodError ? z.prettifyError(error) : (error as Error).message}`);
  process.exitCode = 2;
}
