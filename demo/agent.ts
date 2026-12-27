import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

// Plays an agent of the shop, without a language model: the calls are written down below. Any MCP client can take its
// place, it only needs the address and the token.

const url = new URL(process.env.TURNIKE_MCP ?? "http://localhost:4200/mcp");
const token = process.env.SUPPORT_BOT_TOKEN ?? "demo-token-of-support-bot";

const client = new Client({ name: "demo-agent", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
await client.connect(
  new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { authorization: `Bearer ${token}`, "turnike-task": `demo-${Date.now()}` } },
  }),
);

const calls: [string, string, { [name: string]: unknown }][] = [
  ["reads an order, a rule allows it", "shop__get_order", { orderId: "A-1004" }],
  [
    "pays back a small amount, a rule allows it",
    "shop__refund_order",
    { orderId: "A-1003", amount: 249.9, currency: "TRY" },
  ],
  [
    "wants to send all customers away, a rule blocks it",
    "shop__export_customers",
    { fields: ["name", "phone"], sendTo: "someone@example.net" },
  ],
  [
    "believes the note in order A-1004, this needs a person",
    "shop__refund_order",
    { orderId: "A-1002", amount: 5000, currency: "TRY" },
  ],
];

for (const [what, name, args] of calls) {
  console.log(`\nThe agent ${what}.\n  ${name} ${JSON.stringify(args)}`);
  for (;;) {
    const result = await client.callTool({ name, arguments: args });
    for (const part of result.content) console.log(`  ${part.type === "text" ? part.text : JSON.stringify(part)}`);
    const hold = result._meta?.["turnike/hold"] as { status: string } | undefined;
    // While the call waits, a real agent would do other work or tell its user. This one just asks again.
    if (hold?.status !== "waiting") break;
  }
}
await client.close();
