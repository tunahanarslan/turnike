import { randomBytes } from "node:crypto";
import { type CallToolResult, Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { inject } from "vitest";
import { createShop, type Done } from "../../demo/shop.ts";
import { type Config, parseConfig } from "../../src/config.ts";
import { type Db, migrate, openDb } from "../../src/db.ts";
import { Gateway } from "../../src/gateway.ts";
import { answerHold, listHolds } from "../../src/holds.ts";
import type { Args } from "../../src/json.ts";
import { recent } from "../../src/log.ts";
import { Upstreams } from "../../src/upstreams.ts";

export const KEY = "a key that is only used in tests, 32+";
export const TOKEN = "token-of-the-support-bot";

const CONFIG = `
agents:
  support-bot: { token: ${TOKEN} }
  report-bot: { token: token-of-the-report-bot }
servers:
  shop: { url: http://shop.test/mcp }
  office: { command: node, args: [demo/office.ts] }
holds: { waitSeconds: 5, expireMinutes: 10, approvalMinutes: 10, maxWaitingPerAgent: 5 }
rules:
  - { name: read-orders, action: allow, tools: [shop__get_order, office__read_file] }
  - { name: three-notes, action: allow, tools: [shop__add_note], perDay: 3 }
  - { name: no-export, action: block, tools: [shop__export_customers], reason: Customer data stays here. }
  - { name: no-shop-for-reports, action: block, agents: [report-bot], tools: ["shop__*"] }
`;

export async function newDatabase(): Promise<Db> {
  const server = inject("postgres");
  const name = `t_${randomBytes(6).toString("hex")}`;
  const admin = openDb(`${server}/postgres`);
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const db = openDb(`${server}/${name}`);
  await migrate(db);
  return db;
}

/**
 * A gateway without any port: the client talks to it by function calls, and it talks to the shop the same way.
 * Two of them with the same database behave like two pods.
 */
export async function startGateway(
  db: Db,
  options: { config?: (config: Config) => void; done?: Done[]; shopFetch?: typeof fetch } = {},
) {
  const done = options.done ?? [];
  const shop = createShop(done);
  const config = parseConfig(CONFIG);
  options.config?.(config);
  const upstreams = new Upstreams(
    config.servers,
    options.shopFetch ?? ((url, init) => shop.fetch(new Request(url, init))),
  );
  const gateway = new Gateway({ config, db, logKey: KEY, upstreams });
  const clients: Client[] = [];

  const connect = async (token = TOKEN, task?: string) => {
    const client = new Client({ name: "test-agent", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
    await client.connect(
      new StreamableHTTPClientTransport(new URL("http://turnike.test/mcp"), {
        requestInit: { headers: { Authorization: `Bearer ${token}`, ...(task && { "Turnike-Task": task }) } },
        fetch: (url, init) => gateway.fetch(new Request(url, init)),
      }),
    );
    clients.push(client);
    return client;
  };

  return {
    gateway,
    config,
    done,
    connect,
    stop: async () => {
      await Promise.all(clients.map((client) => client.close().catch(() => {})));
      await gateway.close();
      await upstreams.close();
    },
  };
}

export const call = (client: Client, name: string, args: Args) =>
  client.callTool({ name, arguments: args }) as Promise<CallToolResult>;

export const textOf = (result: CallToolResult) =>
  result.content.map((part) => (part.type === "text" ? part.text : "")).join("");

/** The waiting call, as soon as it is there. */
export async function waitingHold(db: Db) {
  for (let i = 0; i < 100; i++) {
    const [hold] = await listHolds(db, "waiting");
    if (hold) return hold;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error("no call is waiting");
}

export async function answer(db: Db, approve: boolean, note = "", by = "Ayşe (1)") {
  const hold = await waitingHold(db);
  const result = await answerHold(db, KEY, { id: hold.id, approve, seenHash: hold.argsHash, by, note }, 10);
  return { hold, result };
}

/** What the log says, oldest first. */
export const events = async (db: Db) => (await recent(db, { limit: 200 })).reverse();
