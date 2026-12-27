import { afterEach, beforeEach, expect, test } from "vitest";
import { createApp } from "../../src/app.ts";
import { Auth } from "../../src/auth.ts";
import type { Db } from "../../src/db.ts";
import { sha256 } from "../../src/gateway.ts";
import { verify } from "../../src/log.ts";
import { compileRule, ruleSchema } from "../../src/rules.ts";
import { call, events, KEY, newDatabase, startGateway, textOf, waitingHold } from "./setup.ts";

const URL_ = "http://turnike.test";
let db: Db;
let one: Awaited<ReturnType<typeof startGateway>>;
let app: ReturnType<typeof createApp>;

beforeEach(async () => {
  db = await newDatabase();
  one = await startGateway(db);
  const auth = new Auth(
    {
      issuer: "http://sign-in.invalid",
      clientId: "turnike",
      clientSecret: "x",
      publicUrl: URL_,
      role: "turnike-approver",
    },
    db,
  );
  app = createApp({ config: one.config, db, logKey: KEY, gateway: one.gateway, auth, publicUrl: URL_, webDir: "web" });
});
afterEach(async () => {
  await one.stop();
  await db.end();
});

async function session(data: object, seconds = 60): Promise<string> {
  const id = crypto.randomUUID();
  await db.query("INSERT INTO sessions VALUES ($1, $2, now() + make_interval(secs => $3))", [
    sha256(id),
    JSON.stringify(data),
    seconds,
  ]);
  return `turnike_session=${id}`;
}
const ayse = () => session({ person: { subject: "1", name: "Ayşe" } });

const post = (path: string, cookie: string, body: object = {}, origin = URL_) =>
  app.request(`${URL_}${path}`, {
    method: "POST",
    headers: { cookie, origin, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const refund = { orderId: "A-1002", amount: 900, currency: "TRY" };

test("without a finished sign in there is nothing to see", async () => {
  const get = (cookie?: string) => app.request(`${URL_}/api/holds`, { headers: cookie ? { cookie } : {} });
  expect((await get()).status).toBe(401);
  expect((await get("turnike_session=guess")).status).toBe(401);
  expect((await get(await session({ signIn: { state: "s", nonce: "n", verifier: "v" } }))).status).toBe(401);
  expect((await get(await session({ person: { subject: "1", name: "Ayşe" } }, -1))).status).toBe(401);
  expect((await get(await ayse())).status).toBe(200);
});

test("a person sees the arguments, approves, and the waiting call goes through", async () => {
  const cookie = await ayse();
  const pending = call(await one.connect(), "shop__refund_order", refund);
  await waitingHold(db);
  const [hold] = await (await app.request(`${URL_}/api/holds`, { headers: { cookie } })).json();
  expect(hold).toMatchObject({ agent: "support-bot", tool: "shop__refund_order", args: refund, status: "waiting" });
  const response = await post(`/api/holds/${hold.id}/approve`, cookie, { argsHash: hold.argsHash, note: "ok" });
  expect(response.status).toBe(200);
  expect((await pending).isError).toBeFalsy();
  const log = await (await app.request(`${URL_}/api/log?search=approved`, { headers: { cookie } })).json();
  expect(log[0]).toMatchObject({ event: "approved", by: "Ayşe (1)", detail: "ok" });
  expect(await verify(db, KEY)).toMatchObject({ ok: true });
});

test("the report has one line per call", async () => {
  await call(await one.connect(), "shop__get_order", { orderId: "A-1001" });
  const response = await app.request(`${URL_}/api/report.csv?lang=tr`, { headers: { cookie: await ayse() } });
  const lines = new TextDecoder("utf-8", { ignoreBOM: false })
    .decode(await response.arrayBuffer())
    .trim()
    .split("\r\n");
  expect(lines).toHaveLength(2);
  expect(lines[1]).toMatch(/"support-bot","shop__get_order",.*"izin verildi","rule read-orders","tamam"$/);
});

test("the first answer counts", async () => {
  const pending = call(await one.connect(), "shop__refund_order", refund);
  const hold = await waitingHold(db);
  const can = await session({ person: { subject: "2", name: "Can" } });
  const answers = await Promise.all([
    post(`/api/holds/${hold.id}/approve`, await ayse(), { argsHash: hold.argsHash }),
    post(`/api/holds/${hold.id}/reject`, can, { argsHash: hold.argsHash }),
  ]);
  expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
  await pending;
});

test("an approval for other arguments than the waiting ones is refused", async () => {
  one.config.holds.waitSeconds = 0;
  await call(await one.connect(), "shop__refund_order", refund);
  const hold = await waitingHold(db);
  const response = await post(`/api/holds/${hold.id}/approve`, await ayse(), { argsHash: "0".repeat(64) });
  expect(response.status).toBe(409);
  expect((await waitingHold(db)).status).toBe("waiting");
});

test("another website cannot approve with the cookie of a signed in person", async () => {
  one.config.holds.waitSeconds = 0;
  await call(await one.connect(), "shop__refund_order", refund);
  const hold = await waitingHold(db);
  const body = { argsHash: hold.argsHash };
  expect((await post(`/api/holds/${hold.id}/approve`, await ayse(), body, "http://evil.test")).status).toBe(403);
  const noOrigin = await app.request(`${URL_}/api/holds/${hold.id}/approve`, {
    method: "POST",
    headers: { cookie: await ayse() },
  });
  expect(noOrigin.status).toBe(403);
  expect((await waitingHold(db)).status).toBe("waiting");
});

test("the token of an agent does not open the page for people", async () => {
  const response = await app.request(`${URL_}/api/holds`, {
    headers: { authorization: "Bearer token-of-the-support-bot" },
  });
  expect(response.status).toBe(401);
});

test("sign out ends the session on the server", async () => {
  const cookie = await ayse();
  expect((await post("/auth/sign-out", cookie)).status).toBe(204);
  expect((await app.request(`${URL_}/api/me`, { headers: { cookie } })).status).toBe(401);
});

test("a sign in can only be finished by the browser that started it", async () => {
  const response = await app.request(`${URL_}/auth/callback?code=x&state=y`);
  expect(response.headers.get("location")).toBe("/?error=sign-in");
});

test("many calls of the summary are answered with one click, and each has its own entry in the log", async () => {
  one.config.holds.digest = { at: "17:00", timeZone: "UTC", maxWaitingPerAgent: 200 };
  one.config.rules.push(
    compileRule(ruleSchema.parse({ name: "later", action: "hold", tools: ["shop__change_address"], digest: true })),
  );
  const client = await one.connect();
  const addresses = Array.from({ length: 30 }, (_, i) => ({ orderId: "A-1", address: `Street ${i}` }));
  await Promise.all(addresses.map((args) => call(client, "shop__change_address", args)));

  const cookie = await ayse();
  const list = await app.request(`${URL_}/api/holds?list=digest`, { headers: { cookie } });
  const holds = ((await list.json()) as { id: string; argsHash: string }[]).map(({ id, argsHash }) => ({
    id,
    argsHash,
  }));
  expect(holds).toHaveLength(30);
  const wrong = { id: holds[0]?.id, argsHash: "of something else" };
  const all = (answer: string, some: object[], origin?: string) =>
    post(`/api/digest/${answer}`, cookie, { holds: some, note: "looked at all" }, origin);

  expect((await all("approve", holds, "https://evil.example")).status).toBe(403);
  expect((await all("approve", [])).status).toBe(400);
  expect((await post("/api/digest/approve", "", { holds })).status).toBe(401);
  expect(await (await all("approve", [wrong, ...holds.slice(1)])).json()).toEqual({ done: 29, missed: 1 });
  // The second click comes too late for all but the first one.
  expect(await (await all("reject", holds)).json()).toEqual({ done: 1, missed: 29 });

  const entries = await events(db);
  expect(entries.filter((entry) => entry.event === "approved" && entry.by === "Ayşe (1)")).toHaveLength(29);
  expect(entries.filter((entry) => entry.event === "rejected")).toHaveLength(1);
  expect(textOf(await call(client, "shop__change_address", addresses[5] ?? {}))).toBe('"address changed"');
  expect(one.done).toHaveLength(1);
});

test("only files of the page are served", async () => {
  expect((await app.request(`${URL_}/`)).headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  for (const path of [
    "/../package.json",
    "/%2e%2e/package.json",
    "/..%5cpackage.json",
    "/src/App.tsx",
    "/nothing.js",
  ]) {
    expect((await app.request(`${URL_}${path}`)).status, path).toBe(404);
  }
});

test("health does not need the database, readiness does", async () => {
  expect((await app.request(`${URL_}/readyz`)).status).toBe(200);
  const broken = await newDatabase();
  await broken.end();
  const other = createApp({
    config: one.config,
    db: broken,
    logKey: KEY,
    gateway: one.gateway,
    auth: new Auth({} as never, broken),
    publicUrl: URL_,
    webDir: "web",
  });
  expect((await other.request(`${URL_}/readyz`)).status).toBe(503);
  expect((await other.request(`${URL_}/healthz`)).status).toBe(200);
});
