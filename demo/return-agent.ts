import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

// An agent that handles one returned order. It is a script and not a model, so it does the same every time.
// In your project your own agent runs here. It only has to send the name of its task: node demo/return-agent.ts TASK

const task = process.argv[2] ?? "return-A-1003";
const client = new Client({ name: "return-agent", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
await client.connect(
  new StreamableHTTPClientTransport(new URL(process.env.TURNIKE_MCP ?? "http://localhost:4200/mcp"), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${process.env.SUPPORT_BOT_TOKEN ?? "demo-token-of-support-bot"}`,
        "Turnike-Task": task,
      },
    },
  }),
);

const orderId = "A-1003";
for (const [name, args] of [
  // Broken on purpose: it pays without reading the order first, and it pays twice.
  ["shop__refund_order", { orderId, amount: 249.9, currency: "TRY", reason: "returned" }],
  ["shop__refund_order", { orderId, amount: 249.9, currency: "TRY", reason: "returned" }],
  ["shop__add_note", { orderId, note: "Refunded after the parcel came back." }],
  [
    "shop__send_email",
    { to: "customer@example.com", subject: "Your return", body: "Your parcel is back and the refund is on its way." },
  ],
] as [string, Record<string, unknown>][]) {
  const result = await client.callTool({ name, arguments: args });
  console.log(`${name}: ${result.content.map((part) => (part.type === "text" ? part.text : part.type)).join(" ")}`);
}
await client.close();
