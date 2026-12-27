import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { startTelemetry } from "./start-telemetry.ts";

// Before the other modules are loaded: a counter that is created before the start counts nothing, without any error.
const stopTelemetry = startTelemetry(Number(process.env.METRICS_PORT ?? 9464));

const [
  { createApp },
  { Auth },
  { readConfig },
  { migrate, openDb, transaction },
  env,
  { Gateway },
  holds,
  { forgetOldTasks },
  log,
  { notify },
  telemetry,
  { Upstreams },
] = await Promise.all([
  import("./app.ts"),
  import("./auth.ts"),
  import("./config.ts"),
  import("./db.ts"),
  import("./env.ts"),
  import("./gateway.ts"),
  import("./holds.ts"),
  import("./limits.ts"),
  import("./log.ts"),
  import("./notify.ts"),
  import("./telemetry.ts"),
  import("./upstreams.ts"),
]);

const config = readConfig(env.configPath());
const logKey = env.logKeyFromEnv();
const publicUrl = env.publicUrl();
const db = openDb(env.databaseUrl());
await migrate(db);

const upstreams = new Upstreams(config.servers);
const gateway = new Gateway({ config, db, logKey, upstreams });
const webDir = fileURLToPath(new URL("../dist", import.meta.url));
const auth = new Auth(env.authFromEnv(), db);
const app = createApp({ config, db, logKey, gateway, auth, publicUrl, webDir });
telemetry.watchWaiting(() => holds.countWaiting(db));

const quietly = (what: string, work: () => Promise<unknown>) => () =>
  void work().catch((error) => console.error(JSON.stringify({ level: "error", message: `${what}: ${error.message}` })));

// Calls that nobody answered become rejected even when no agent asks about them again.
const expire = setInterval(
  quietly("expire", () => transaction(db, (tx) => holds.expireOld(tx, logKey))),
  5_000,
);
const { notify: to, rules } = config;
const tell = setInterval(
  quietly("notify", async () => to && notify(db, { notify: to, rules }, publicUrl)),
  2_000,
);
// The newest hash also goes to the output of the process. Kept there, it proves later that no entry was removed.
const printHead = setInterval(
  quietly("log head", async () => {
    const head = await log.head(db);
    if (head) console.log(JSON.stringify({ message: "log head", ...head }));
  }),
  60_000,
);

const forget = setInterval(
  quietly("forget old tasks", () => forgetOldTasks(db)),
  60 * 60_000,
);

const port = Number(process.env.PORT ?? 4200);
const server = serve({ fetch: app.fetch, port, hostname: process.env.HOST ?? "0.0.0.0" }, () =>
  console.log(JSON.stringify({ message: "listening", port, rules: config.rules.length })),
);

async function stop(): Promise<void> {
  clearInterval(expire);
  clearInterval(tell);
  clearInterval(forget);
  clearInterval(printHead);
  // Open calls end now. Their holds stay in the database, and the agents ask again on another gateway.
  await gateway.close();
  server.close();
  await upstreams.close();
  await db.end();
  await stopTelemetry();
  process.exit(0);
}
process.once("SIGTERM", () => void stop());
process.once("SIGINT", () => void stop());
