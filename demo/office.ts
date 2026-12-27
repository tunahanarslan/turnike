import { DatabaseSync } from "node:sqlite";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";

// Made up office tools, started as a program (stdio). The files and the database live in memory and die with it.

const files = new Map([
  ["handbook/returns.md", "Returns are free for 30 days. Refunds above 250 TRY need a team lead."],
  ["handbook/tone.md", "Write short sentences. Be kind. Never promise a date."],
  ["finance/salaries.csv", "name,salary\nexample person,1"],
  ["config/.env", "PAYMENT_KEY=not-a-real-key"],
]);

const db = new DatabaseSync(":memory:");
db.exec(`
  CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT, stock INTEGER, price REAL);
  INSERT INTO products (name, stock, price) VALUES ('blue mug', 14, 120), ('tea tray', 0, 340), ('red scarf', 5, 275);
  CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT, phone TEXT);
  INSERT INTO customers (name, phone) VALUES ('Example Person', '000');
`);

const text = (value: unknown) => ({
  content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value) }],
});
const failed = (message: string) => ({ ...text(message), isError: true });

serveStdio(() => {
  const office = new McpServer({ name: "demo-office", version: "1.0.0" });
  office.registerTool(
    "list_files",
    { description: "List the files in a folder", inputSchema: z.object({ folder: z.string() }) },
    ({ folder }) => text([...files.keys()].filter((path) => path.startsWith(folder))),
  );
  office.registerTool(
    "read_file",
    { description: "Read a text file", inputSchema: z.object({ path: z.string() }) },
    ({ path }) => (files.has(path) ? text(files.get(path)) : failed("no such file")),
  );
  office.registerTool(
    "write_file",
    { description: "Create or replace a text file", inputSchema: z.object({ path: z.string(), text: z.string() }) },
    (args) => {
      files.set(args.path, args.text);
      return text("written");
    },
  );
  office.registerTool(
    "delete_file",
    { description: "Delete a file", inputSchema: z.object({ path: z.string() }) },
    ({ path }) => (files.delete(path) ? text("deleted") : failed("no such file")),
  );
  office.registerTool(
    "run_query",
    { description: "Run one SQL statement on the shop database", inputSchema: z.object({ sql: z.string() }) },
    ({ sql }) => {
      try {
        return text(db.prepare(sql).all());
      } catch (error) {
        return failed((error as Error).message);
      }
    },
  );
  office.registerTool(
    "create_ticket",
    {
      description: "Create a ticket for the support team",
      inputSchema: z.object({
        title: z.string(),
        body: z.string(),
        priority: z.enum(["low", "normal", "high"]).optional(),
      }),
    },
    ({ title }) => text(`ticket created: ${title}`),
  );
  office.registerTool(
    "fetch_page",
    { description: "Read a web page as text", inputSchema: z.object({ url: z.string() }) },
    // The demo never opens a connection to anywhere.
    ({ url }) => text(`demo text of ${url}`),
  );
  return office;
});
