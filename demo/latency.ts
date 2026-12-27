import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

// How much time does the gateway add to a call? The same tool is called directly and through Turnike, in turns, so
// that a slow moment of the computer hits both. Runs inside the network of the demo, next to both servers:
//   docker compose run --rm --no-deps turnike node demo/latency.ts

const ways = {
  direct: { url: process.env.SHOP_URL ?? "http://shop:8080/mcp", token: "none" },
  "through Turnike": {
    url: process.env.TURNIKE_MCP ?? "http://turnike:4200/mcp",
    token: "demo-token-of-support-bot",
  },
};
const COUNT = Number(process.env.COUNT ?? 1000);

async function connect({ url, token }: { url: string; token: string }): Promise<Client> {
  const client = new Client({ name: "latency", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
  const requestInit = { headers: { authorization: `Bearer ${token}`, "turnike-task": `latency-${Date.now()}` } };
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit }));
  return client;
}

async function one(client: Client, name: string): Promise<number> {
  const started = performance.now();
  const result = await client.callTool({ name, arguments: { orderId: "A-1001" } });
  const ms = performance.now() - started;
  if (result.isError) throw new Error(JSON.stringify(result.content));
  return ms;
}

const at = (sorted: number[], share: number) => sorted[Math.ceil(sorted.length * share) - 1] ?? 0;
const clients = Object.entries(ways).map(async ([way, target]) => ({
  way,
  tool: way === "direct" ? "get_order" : "shop__get_order",
  client: await connect(target),
}));

for (const parallel of [1, 10]) {
  const times = new Map<string, number[]>();
  for (const { way, tool, client } of await Promise.all(clients)) {
    for (let i = 0; i < 100; i++) await one(client, tool); // warm up
    times.set(way, []);
  }
  for (let block = 0; block < 10; block++) {
    for (const { way, tool, client } of await Promise.all(clients)) {
      const found = times.get(way) as number[];
      let left = COUNT / 10;
      await Promise.all(
        Array.from({ length: parallel }, async () => {
          while (left-- > 0) found.push(await one(client, tool));
        }),
      );
    }
  }
  console.log(`\n${parallel} at a time, ${COUNT} calls each way, milliseconds`);
  console.table(
    Object.fromEntries(
      [...times].map(([way, found]) => {
        found.sort((a, b) => a - b);
        const show = (share: number) => Number(at(found, share).toFixed(1));
        return [way, { p50: show(0.5), p95: show(0.95), p99: show(0.99) }];
      }),
    ),
  );
}
for (const { client } of await Promise.all(clients)) await client.close();
