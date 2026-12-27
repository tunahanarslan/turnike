import { type CallToolResult, Client, StreamableHTTPClientTransport, type Tool } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { ServerConfig } from "./config.ts";
import { definitionOf } from "./definitions.ts";
import type { Args, Json } from "./json.ts";

const LIST_FOR_MS = 30_000;

/** One tool behind the gateway. `listed` is what the agent gets to see. */
export type Target = {
  listed: Tool;
  definition: Json;
  config: ServerConfig;
  call: (args: Args) => Promise<CallToolResult>;
};

/** One real MCP server behind the gateway. Connects on first use, and again after the connection was lost. */
class Upstream {
  readonly name: string;
  readonly config: ServerConfig;
  readonly #fetch: typeof fetch;
  #client: Promise<Client> | null = null;
  #tools: { list: Tool[]; until: number } | null = null;

  constructor(name: string, config: ServerConfig, fetcher: typeof fetch) {
    this.name = name;
    this.config = config;
    this.#fetch = fetcher;
  }

  async #connect(): Promise<Client> {
    const client = new Client(
      { name: "turnike", version: "0.1.0" },
      { versionNegotiation: { mode: "auto" }, openTelemetry: true },
    );
    client.onclose = () => {
      this.#client = null;
      this.#tools = null;
    };
    const config = this.config;
    await client.connect(
      "url" in config
        ? new StreamableHTTPClientTransport(new URL(config.url), {
            requestInit: { headers: config.headers },
            fetch: this.#fetch,
          })
        : // The child gets only the variables that are named in the file, not the database password of the gateway.
          new StdioClientTransport({ command: config.command, args: config.args, env: config.env, stderr: "inherit" }),
    );
    return client;
  }

  #connected(): Promise<Client> {
    this.#client ??= this.#connect().catch((error) => {
      this.#client = null;
      throw error;
    });
    return this.#client;
  }

  async tools(): Promise<Tool[]> {
    if (this.#tools && this.#tools.until > Date.now()) return this.#tools.list;
    const client = await this.#connected();
    // A server that is started here answers only when it is up, so this limit is also the time it has to start.
    const { tools } = await client.listTools({}, { timeout: this.config.timeoutSeconds * 1000 });
    this.#tools = { list: tools, until: Date.now() + LIST_FOR_MS };
    return tools;
  }

  /** Sent once. A call that fails half way is never repeated, because the server may already have done the work. */
  async call(tool: string, args: Args): Promise<CallToolResult> {
    const client = await this.#connected();
    try {
      return (await client.callTool(
        { name: tool, arguments: args },
        { timeout: this.config.timeoutSeconds * 1000 },
      )) as CallToolResult;
    } catch (error) {
      // The next call starts with a new connection.
      await this.close();
      throw error;
    }
  }

  async close(): Promise<void> {
    const client = this.#client;
    this.#client = null;
    this.#tools = null;
    await client?.then((open) => open.close()).catch(() => {});
  }
}

export class Upstreams {
  readonly #servers: Map<string, Upstream>;

  /** Tests pass their own fetch and need no network. */
  constructor(servers: Record<string, ServerConfig>, fetcher: typeof fetch = fetch) {
    this.#servers = new Map(
      Object.entries(servers).map(([name, config]) => [name, new Upstream(name, config, fetcher)]),
    );
  }

  /** All tools of all servers, called "server__tool". A server that is away is left out and reported. */
  async tools(onError: (server: string, error: Error) => void): Promise<Target[]> {
    const lists = await Promise.all(
      [...this.#servers.values()].map(async (server) => {
        try {
          return (await server.tools()).map((tool) => this.#target(server, tool));
        } catch (error) {
          onError(server.name, error as Error);
          return [];
        }
      }),
    );
    return lists.flat();
  }

  /** The server and the tool behind a name, or null when there is no such tool. Throws when the server is away. */
  async find(name: string): Promise<Target | null> {
    const split = name.indexOf("__");
    const server = this.#servers.get(name.slice(0, split));
    const tool = name.slice(split + 2);
    if (split < 0 || !server) return null;
    const known = (await server.tools()).find((one) => one.name === tool);
    return known ? this.#target(server, known) : null;
  }

  #target(server: Upstream, tool: Tool): Target {
    return {
      listed: { ...tool, name: `${server.name}__${tool.name}` },
      definition: definitionOf(tool),
      config: server.config,
      call: (args) => server.call(tool.name, args),
    };
  }

  async close(): Promise<void> {
    await Promise.all([...this.#servers.values()].map((server) => server.close()));
  }
}
