import { parseArgs } from "node:util";
import { readConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { configPath, databaseUrl, logKeyFromEnv } from "./env.ts";
import type { Args } from "./json.ts";
import { verify } from "./log.ts";
import { entriesBetween, summarize, toCsv } from "./report.ts";
import { decide } from "./rules.ts";

const USAGE = `turnike verify [--head SEQ:HASH]            check that nobody changed the log
turnike report [--from DATE] [--to DATE] [--lang en|tr]   who did what and who approved it, as CSV
turnike try --agent NAME --tool SERVER__TOOL --args JSON  what the rules say about a call, without making it`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    head: { type: "string" },
    from: { type: "string", default: "0000" },
    to: { type: "string", default: "9999" },
    lang: { type: "string", default: "en" },
    agent: { type: "string", default: "" },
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
      const decision = decide(rules, { agent: values.agent, tool: values.tool, args: JSON.parse(values.args) as Args });
      const names = decision.rules.map((rule) => rule.name).join(", ");
      console.log(`${decision.action}: ${names || "no rule matches, so a person decides"}`);
      return 0;
    }
    default:
      console.log(USAGE);
      return positionals[0] ? 1 : 0;
  }
}

process.exitCode = await main();
