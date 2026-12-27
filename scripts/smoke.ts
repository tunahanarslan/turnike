import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

// Goes through a running installation from the outside, like an agent and a person would: real sign in at Keycloak,
// a held call, an approval, the log. Used for Docker Compose and for the cluster.

const BASE = process.env.TURNIKE_URL ?? "http://localhost:4200";
const PROMETHEUS = process.env.PROMETHEUS_URL ?? "";
const JAEGER = process.env.JAEGER_URL ?? "";

/** The smallest browser that can sign in: it follows redirects and keeps the cookies of each server. */
export class Browser {
  readonly #cookies = new Map<string, Map<string, string>>();

  async go(url: string, form?: Record<string, string>): Promise<{ url: string; html: string }> {
    let next = url;
    let body = form && new URLSearchParams(form);
    for (let i = 0; i < 10; i++) {
      const response = await this.fetch(next, body && { method: "POST", body });
      const location = response.headers.get("location");
      if (!location) return { url: next, html: await response.text() };
      await response.body?.cancel();
      next = new URL(location, next).href;
      body = undefined;
    }
    throw new Error("too many redirects");
  }

  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const { origin } = new URL(url);
    const jar = this.#cookies.get(origin) ?? new Map<string, string>();
    this.#cookies.set(origin, jar);
    const headers = new Headers(init.headers);
    headers.set("cookie", [...jar].map(([name, value]) => `${name}=${value}`).join("; "));
    if (init.method === "POST") headers.set("origin", origin);
    const response = await fetch(url, { ...init, headers, redirect: "manual" });
    for (const line of response.headers.getSetCookie()) {
      const [, name = "", value = ""] = /^([^=]+)=([^;]*)/.exec(line) ?? [];
      if (/max-age=0/i.test(line) || value === "") jar.delete(name);
      else jar.set(name, value);
    }
    return response;
  }
}

export async function signIn(user: string, password: string): Promise<{ browser: Browser; url: string }> {
  const browser = new Browser();
  const page = await browser.go(`${BASE}/auth/sign-in`);
  const action = /<form[^>]*id="kc-form-login"[^>]*action="([^"]+)"/.exec(page.html)?.[1]?.replaceAll("&amp;", "&");
  assert(action, `no sign in form at ${page.url}`);
  const { url } = await browser.go(action, { username: user, password });
  return { browser, url };
}

export async function agent(token: string, task = `smoke-${Date.now()}`): Promise<Client> {
  const client = new Client({ name: "smoke", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
  const headers = { authorization: `Bearer ${token}`, "turnike-task": task };
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers } }));
  return client;
}

export async function until<T>(what: string, seconds: number, look: () => Promise<T | undefined | false>): Promise<T> {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const found = await look().catch(() => undefined);
    if (found) return found;
    if (Date.now() > end) throw new Error(`${what}: not within ${seconds} seconds`);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

type Held = { id: string; argsHash: string; args: { [name: string]: unknown } };

export async function waitingCall(browser: Browser, tool: string, field: string, value: unknown): Promise<Held> {
  return until(`${tool} on the approval page`, 20, async () => {
    const holds = (await (await browser.fetch(`${BASE}/api/holds`)).json()) as (Held & { tool: string })[];
    return holds.find((hold) => hold.tool === tool && hold.args[field] === value);
  });
}

export async function answer(browser: Browser, hold: Held, how: "approve" | "reject", note = ""): Promise<number> {
  const response = await browser.fetch(`${BASE}/api/holds/${hold.id}/${how}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ argsHash: hold.argsHash, note }),
  });
  await response.body?.cancel();
  return response.status;
}

if (import.meta.main ?? process.argv[1]?.endsWith("smoke.ts")) {
  const started = Date.now();
  const step = (text: string) => console.log(`ok  ${text}`);
  const firstText = (result: Awaited<ReturnType<Client["callTool"]>>) =>
    result.content[0]?.type === "text" ? result.content[0].text : "";

  await until("the gateway", 60, async () => (await fetch(`${BASE}/readyz`)).ok);
  assert.equal((await fetch(`${BASE}/mcp`, { method: "POST" })).status, 401);
  step("an agent without a token gets nothing");

  assert.match((await signIn("can", "demo-can")).url, /error=role/);
  step("a person without the role cannot see the page");

  const { browser, url } = await signIn("ayse", "demo-ayse");
  assert.equal(url, `${BASE}/`);
  const { name } = (await (await browser.fetch(`${BASE}/api/me`)).json()) as { name: string };
  assert.equal(name, "Ayşe Demo");
  step("a person with the role is signed in");

  const bot = await agent("demo-token-of-support-bot");
  const { tools } = await bot.listTools();
  assert(
    tools.some((tool) => tool.name === "shop__get_order") && tools.some((tool) => tool.name === "office__read_file"),
  );
  step(`${tools.length} tools from two servers, one over HTTP and one over stdio`);

  assert.match(firstText(await bot.callTool({ name: "shop__get_order", arguments: { orderId: "A-1001" } })), /shipped/);
  step("a harmless call goes through");

  const infected = await bot.callTool({ name: "shop__get_order", arguments: { orderId: "A-1004" } });
  assert.match(firstText(infected), /^Turnike: something in the answer below looks like an attack/);
  step("an order that a customer wrote into a note arrives with a warning");

  const out = { fields: ["name"], sendTo: "someone@example.net" };
  assert.match(
    firstText(await bot.callTool({ name: "shop__export_customers", arguments: out })),
    /^Blocked by the rule/,
  );
  step("a forbidden call is blocked");

  // Another amount each time, so that the test can run twice against the same database.
  const amount = 1000 + (Date.now() % 100_000);
  const refund = { orderId: "A-1002", amount, currency: "TRY", reason: "password: hunter22" };
  const pending = bot.callTool({ name: "shop__refund_order", arguments: refund });
  const hold = await waitingCall(browser, "shop__refund_order", "amount", amount);
  assert(!JSON.stringify(hold.args).includes("hunter22"));
  // A person needs a moment too. In this time the message goes to the chat, which the workflow looks into.
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  assert.equal(await answer(browser, { ...hold, argsHash: "0".repeat(64) }, "approve"), 409);
  assert.equal(await answer(browser, hold, "approve", "smoke test"), 200);
  assert.equal(firstText(await pending), JSON.stringify(`refunded ${amount} TRY`));
  step("a held call goes through after the approval, and only then");

  const reports = await agent("demo-token-of-report-bot");
  const ticket = {
    name: "office__create_ticket",
    arguments: { title: `Smoke test ${Date.now()}`, body: "No printer" },
  };
  assert.match(firstText(await reports.callTool(ticket)), /collected for the daily summary/);
  const summary = (await (await browser.fetch(`${BASE}/api/holds?list=digest`)).json()) as Held[];
  const mine = summary.filter((held) => held.args.title === ticket.arguments.title);
  assert.equal(mine.length, 1);
  const sent = await browser.fetch(`${BASE}/api/digest/approve`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ holds: mine.map(({ id, argsHash }) => ({ id, argsHash })) }),
  });
  assert.deepEqual(await sent.json(), { done: 1, missed: 0 });
  assert(!(await reports.callTool(ticket)).isError);
  step("a call of low risk waits in the daily summary and goes through after the approval");

  const page = { name: "office__fetch_page", arguments: { url: "https://www.example.com/news" } };
  for (let i = 1; i <= 4; i++) assert(!(await reports.callTool(page)).isError, `page ${i}`);
  assert.match(firstText(await reports.callTool(page)), /^Stopped: the limit of this task is reached/);
  await reports.close();
  step("a task stops when its estimated cost is used up");

  const check = (await (await browser.fetch(`${BASE}/api/log/check`)).json()) as { ok: boolean; entries: number };
  assert.equal(check.ok, true);
  step(`the log is intact, ${check.entries} entries`);

  if (PROMETHEUS) {
    const query = 'sum(turnike_calls_total{result="approved"})';
    await until("the metric in Prometheus", 20, async () => {
      const answer = await (await fetch(`${PROMETHEUS}/api/v1/query?query=${encodeURIComponent(query)}`)).json();
      return Number(answer.data.result[0]?.value[1]) > 0;
    });
    step("Prometheus counts the approved call");
  }
  if (JAEGER) {
    await until("the trace in Jaeger", 20, async () => {
      const query = new URLSearchParams({
        "query.service_name": "turnike",
        "query.start_time_min": new Date(started).toISOString(),
        "query.start_time_max": new Date().toISOString(),
      });
      const answer = await (await fetch(`${JAEGER}/api/v3/traces?${query}`)).text();
      assert(!answer.includes("hunter22") && !answer.includes("someone@example.net"), "arguments in a trace");
      return answer.includes("turnike wait for a person");
    });
    step("Jaeger has the trace");
  }
  await bot.close();
}
