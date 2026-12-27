import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import type { Auth } from "./auth.ts";
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import type { Gateway } from "./gateway.ts";
import { type Answer, answerHold, listHolds } from "./holds.ts";
import { recent, verify } from "./log.ts";
import { entriesBetween, summarize, toCsv } from "./report.ts";
import type { Reason } from "./rules.ts";
import { answerSeconds } from "./telemetry.ts";

type Parts = {
  config: Config;
  db: Db;
  logKey: string;
  gateway: Gateway;
  auth: Auth;
  publicUrl: string;
  webDir: string;
};

const answerSchema = z.strictObject({
  argsHash: z.string(),
  note: z.string().trim().max(500).default(""),
});

const manyAnswersSchema = z.strictObject({
  holds: z
    .array(z.strictObject({ id: z.uuid(), argsHash: z.string() }))
    .min(1)
    .max(500),
  note: z.string().trim().max(500).default(""),
});

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

/** Questions of the gateway itself. */
const OUR_REASONS: [string, Reason][] = [
  [
    "(changed tool)",
    {
      en: "The server changed what it tells agents about this tool. The tool is off until you accept the new text.",
      tr: "Sunucu, bu araç hakkında ajanlara söylediği metni değiştirdi. Yeni metni kabul edene kadar araç kapalı.",
    },
  ],
  [
    "(suspicious tool)",
    {
      en: "The description of this new tool looks like an order to the agent. The tool is off until you accept it.",
      tr: "Bu yeni aracın açıklaması ajana verilmiş bir emre benziyor. Kabul edene kadar araç kapalı.",
    },
  ],
];

/** Everything that listens on the main port: /mcp for agents, the rest for people. */
export function createApp({ config, db, logKey, gateway, auth, publicUrl, webDir }: Parts): Hono {
  const app = new Hono();

  app.all("/mcp", (c) => gateway.fetch(c.req.raw));

  app.get("/healthz", (c) => c.text("ok"));
  app.get("/readyz", async (c) => {
    try {
      await db.query("SELECT 1");
      return c.text("ok");
    } catch {
      return c.text("the database is away", 503);
    }
  });

  app.use(
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
      },
      referrerPolicy: "no-referrer",
    }),
  );

  app.get("/auth/sign-in", auth.signIn);
  app.get("/auth/callback", auth.callback);

  // Another website can make a browser send requests here, but it cannot set the Origin header to ours.
  app.use(async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.header("origin") !== new URL(publicUrl).origin) {
      return c.json({ error: "wrong origin" }, 403);
    }
    await next();
  });
  app.post("/auth/sign-out", auth.signOut);

  const reasons = new Map([...config.rules.map((rule) => [rule.name, rule.reason] as const), ...OUR_REASONS]);
  const api = new Hono<{ Variables: { person: { subject: string; name: string } } }>()
    .use(auth.required)
    .use(bodyLimit({ maxSize: 100_000 }))
    .get("/me", (c) => c.json({ name: c.get("person").name }))
    .get("/holds", async (c) => {
      const which = z.enum(["waiting", "digest", "answered"]).catch("waiting").parse(c.req.query("list"));
      const holds = await listHolds(db, which);
      return c.json(holds.map((hold) => ({ ...hold, reasons: hold.rules.map((rule) => reasons.get(rule) ?? null) })));
    })
    .post("/holds/:id/:answer{approve|reject}", async (c) => {
      const id = z.uuid().safeParse(c.req.param("id"));
      const body = answerSchema.safeParse(await c.req.json().catch(() => null));
      if (!id.success || !body.success) return c.json({ error: "bad request" }, 400);
      const person = c.get("person");
      const result = await answerHold(
        db,
        logKey,
        {
          id: id.data,
          approve: c.req.param("answer") === "approve",
          seenHash: body.data.argsHash,
          // Names can change or repeat, the subject of the sign in service cannot.
          by: `${person.name} (${person.subject})`,
          note: body.data.note,
        },
        config.holds.approvalMinutes,
      );
      if (result !== "done") return c.json({ error: result }, 409);
      const { rows } = await db.query<{ s: number }>(
        "SELECT extract(epoch FROM decided_at - created_at)::float AS s FROM holds WHERE id = $1",
        [id.data],
      );
      answerSeconds.record(rows[0]?.s ?? 0, { answer: c.req.param("answer") });
      return c.json({ ok: true });
    })
    // One click for many calls of the summary. Every call still gets its own answer and its own entry in the log.
    .post("/digest/:answer{approve|reject}", async (c) => {
      const body = manyAnswersSchema.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: "bad request" }, 400);
      const person = c.get("person");
      const results: Answer[] = [];
      for (const { id, argsHash } of body.data.holds) {
        const answer = {
          id,
          approve: c.req.param("answer") === "approve",
          seenHash: argsHash,
          by: `${person.name} (${person.subject})`,
          note: body.data.note,
        };
        results.push(await answerHold(db, logKey, answer, config.holds.approvalMinutes));
      }
      const done = results.filter((result) => result === "done").length;
      return c.json({ done, missed: results.length - done });
    })
    .get("/log", async (c) => {
      const before = Number(c.req.query("before")) || undefined;
      return c.json(await recent(db, { ...(before && { before }), search: c.req.query("search") ?? "" }));
    })
    .get("/log/check", async (c) => c.json(await verify(db, logKey)))
    .get("/report.csv", async (c) => {
      const lines = summarize(await entriesBetween(db, c.req.query("from") ?? "", c.req.query("to") ?? "9999"));
      return c.body(toCsv(lines, c.req.query("lang") === "tr" ? "tr" : "en"), 200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="turnike.csv"',
      });
    });
  app.route("/api", api);

  app.get("*", async (c) => {
    const path = normalize(c.req.path).replaceAll("\\", "/");
    const file = path === "/" ? "/index.html" : path;
    const type = TYPES[extname(file)];
    if (!type || file.includes("..")) return c.notFound();
    try {
      const content = await readFile(join(webDir, file));
      // Vite puts a hash of the content into the names of the files in /assets.
      const cache = file.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache";
      return c.body(content, 200, { "Content-Type": type, "Cache-Control": cache });
    } catch {
      return c.notFound();
    }
  });

  app.onError((error, c) => {
    console.error(JSON.stringify({ level: "error", path: c.req.path, message: error.message }));
    return c.json({ error: "something went wrong, see the log of the gateway" }, 500);
  });
  return app;
}
