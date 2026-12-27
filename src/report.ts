import type { Db } from "./db.ts";
import { canonical } from "./json.ts";
import type { Entry } from "./log.ts";

/** One line per call: who did what, which rule or person decided, and how it ended. */
export type Line = {
  at: string;
  agent: string;
  tool: string;
  args: string;
  decision: string;
  decidedBy: string;
  result: string;
};

const SUSPICIOUS = ", suspicious text in the answer";

/** Puts the entries of each call together. Entries must come in the order in which they were written. */
export function summarize(entries: Iterable<Entry>): Line[] {
  const calls = new Map<string, Line>();
  for (const entry of entries) {
    let line = calls.get(entry.call);
    if (!line) {
      line = {
        at: entry.at,
        agent: entry.agent,
        tool: entry.tool,
        args: entry.args === undefined ? "" : canonical(entry.args),
        decision: "",
        decidedBy: "",
        result: "not made",
      };
      calls.set(entry.call, line);
    }
    switch (entry.event) {
      case "allowed":
      case "blocked":
        line.decision = entry.event;
        line.decidedBy = entry.rules?.length ? `rule ${entry.rules.join(", ")}` : (entry.detail ?? "");
        if (entry.event === "allowed") line.result = "started, no end in the log";
        break;
      case "held":
        line.decision = "waiting";
        break;
      case "approved":
      case "rejected":
        line.decision = entry.event;
        line.decidedBy = `${entry.by}${entry.detail ? `: ${entry.detail}` : ""}`;
        break;
      case "expired":
        if (line.decision !== "approved") line.decision = "rejected";
        line.decidedBy ||= entry.detail ?? "";
        if (line.decision === "approved") line.result = "not made, the agent did not come back";
        break;
      case "released":
        line.result = "started, no end in the log";
        break;
      case "finished":
        line.result = `${entry.detail ?? "ok"}${entry.found ? SUSPICIOUS : ""}`;
        break;
      case "failed":
        line.result = `unknown: ${entry.detail}`;
        break;
    }
  }
  return [...calls.values()];
}

const COLUMNS: [keyof Line, { en: string; tr: string }][] = [
  ["at", { en: "Time (UTC)", tr: "Zaman (UTC)" }],
  ["agent", { en: "Agent", tr: "Ajan" }],
  ["tool", { en: "Tool", tr: "Araç" }],
  ["args", { en: "Arguments", tr: "Parametreler" }],
  ["decision", { en: "Decision", tr: "Karar" }],
  ["decidedBy", { en: "Decided by", tr: "Karar veren" }],
  ["result", { en: "Result", tr: "Sonuç" }],
];

const TURKISH: Record<string, string> = {
  allowed: "izin verildi",
  blocked: "engellendi",
  waiting: "bekliyor",
  approved: "onaylandı",
  rejected: "reddedildi",
  ok: "tamam",
  [`ok${SUSPICIOUS}`]: "tamam, cevapta şüpheli metin var",
  "not made": "yapılmadı",
  "not made, the agent did not come back": "yapılmadı, ajan geri gelmedi",
  "started, no end in the log": "başladı, sonu günlükte yok",
  "nobody answered in time": "kimse zamanında cevaplamadı",
};

/** A cell that starts with = or @ would be run as a formula by a spreadsheet, and agents write these texts. */
function cell(text: string): string {
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function toCsv(lines: Line[], language: "en" | "tr"): string {
  const rows = [
    COLUMNS.map(([, title]) => cell(title[language])),
    ...lines.map((line) =>
      COLUMNS.map(([key]) => {
        // Only our own words are translated, never what an agent sent.
        const ours = key === "decision" || key === "decidedBy" || key === "result";
        return cell((ours && language === "tr" && TURKISH[line[key]]) || line[key]);
      }),
    ),
  ];
  // The mark at the start tells Excel that the file is UTF-8, otherwise Turkish letters break.
  return `\uFEFF${rows.map((row) => row.join(",")).join("\r\n")}\r\n`;
}

/** Entries of the calls that began in the period, with everything that happened to them later. */
export async function entriesBetween(db: Db, from: string, to: string): Promise<Entry[]> {
  const { rows } = await db.query<{ entry: string }>("SELECT entry FROM log ORDER BY seq");
  const entries = rows.map((row) => JSON.parse(row.entry) as Entry);
  const began = new Set<string>();
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!seen.has(entry.call) && entry.at >= from && entry.at < to) began.add(entry.call);
    seen.add(entry.call);
  }
  return entries.filter((entry) => began.has(entry.call));
}
