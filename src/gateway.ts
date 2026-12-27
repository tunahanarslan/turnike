import { createHash, randomUUID } from "node:crypto";
import { type CallToolResult, createMcpHandler, type McpHttpHandler, Server } from "@modelcontextprotocol/server";
import { cleanAnswer } from "./clean.ts";
import type { Config } from "./config.ts";
import { type Db, transaction } from "./db.ts";
import { Definitions } from "./definitions.ts";
import { type Hold, markTold, openHold, useApproval, waitForAnswer } from "./holds.ts";
import { type Args, canonical, fingerprint } from "./json.ts";
import { checkSpending, countUse, LimitReached, type Spending, spend } from "./limits.ts";
import { append, type NewEntry } from "./log.ts";
import { mask, maskText } from "./mask.ts";
import { alwaysBlocked, canWait, decide, type Rule } from "./rules.ts";
import { callsTotal, forwardSeconds, foundTotal, inSpan, ownSeconds } from "./telemetry.ts";
import type { Target, Upstreams } from "./upstreams.ts";

type From = { agent: string; task: string | undefined };
export type Deps = { config: Config; db: Db; logKey: string; upstreams: Upstreams };

/** The agent program sends it with every request. The model does not see it and cannot change it. */
const TASK_HEADER = "turnike-task";
const TASK = /^[\w.:-]{1,100}$/;

const names = (rules: Rule[]) => rules.map((rule) => rule.name);

/** A "no" is a tool result, not a protocol error, so that the model can read it and tell the user. */
const refusal = (text: string, hold?: Hold): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text }],
  ...(hold && {
    _meta: { "turnike/hold": { id: hold.id, status: hold.status, expiresAt: hold.expiresAt.toISOString() } },
  }),
});

function answerText(hold: Hold): string {
  const note = hold.note ? ` Their note: ${hold.note}` : "";
  switch (hold.status) {
    case "waiting":
      if (hold.digestAt && hold.digestAt.getTime() > Date.now()) {
        return (
          `Not done yet: this call is collected for the daily summary, which a person gets at ${hold.digestAt.toISOString()} ` +
          `(hold ${hold.id}). Go on with other work, and call the same tool again with exactly the same arguments after that.`
        );
      }
      return (
        `Not done yet: this call waits for a person to approve it (hold ${hold.id}). ` +
        "Call the same tool again with exactly the same arguments to get the answer. " +
        `If nobody answers by ${hold.expiresAt.toISOString()}, it is rejected.`
      );
    case "rejected":
      return `Rejected by a person. The call was not made.${note}`;
    case "expired":
      return hold.decidedAt
        ? "The approval was not used in time. The call was not made. The same call again asks a person again."
        : "Rejected: nobody answered in time. The call was not made.";
    default:
      return "This approval cannot be used any more. The same call again asks a person again.";
  }
}

export class Gateway {
  readonly #deps: Deps;
  readonly #agents: Map<string, string>;
  readonly #handler: McpHttpHandler;
  readonly #definitions: Definitions;

  constructor(deps: Deps) {
    this.#deps = deps;
    this.#definitions = new Definitions(deps.db, deps.logKey);
    // Looked up by hash, so the time it takes says nothing about how much of a guess was right.
    this.#agents = new Map(Object.entries(deps.config.agents).map(([name, { token }]) => [sha256(token), name]));
    this.#handler = createMcpHandler(
      (context) =>
        this.#server(context.authInfo?.clientId ?? "", context.requestInfo?.headers.get(TASK_HEADER) ?? undefined),
      {
        maxRequestBodySize: 1024 * 1024,
        onerror: (error) => console.error(JSON.stringify({ level: "warn", message: error.message })),
      },
    );
  }

  async fetch(request: Request): Promise<Response> {
    const token = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    const agent = token && this.#agents.get(sha256(token));
    if (!agent) {
      return Response.json(
        { error: "unknown agent token" },
        { status: 401, headers: { "WWW-Authenticate": "Bearer" } },
      );
    }
    const task = request.headers.get(TASK_HEADER);
    if (task !== null && !TASK.test(task)) {
      return Response.json({ error: "Turnike-Task has up to 100 letters, digits and _ . : -" }, { status: 400 });
    }
    return this.#handler.fetch(request, { authInfo: { token, clientId: agent, scopes: [] } });
  }

  close(): Promise<void> {
    return this.#handler.close();
  }

  /** A new small MCP server for every request. All memory between requests is in PostgreSQL. */
  #server(agent: string, task: string | undefined): Server {
    const { config, upstreams } = this.#deps;
    const server = new Server(
      { name: "turnike", version: "0.1.0" },
      { capabilities: { tools: {} }, openTelemetry: true },
    );
    server.setRequestHandler("tools/list", async () => {
      const tools = await upstreams.tools((name, error) =>
        console.error(JSON.stringify({ level: "error", message: `server ${name} is away: ${error.message}` })),
      );
      const listed = [];
      for (const tool of tools) {
        if (!alwaysBlocked(config.rules, agent, tool.listed.name) && (await this.#known(tool)))
          listed.push(tool.listed);
      }
      return { tools: listed };
    });
    server.setRequestHandler("tools/call", async (request, context) => {
      const { name, arguments: args = {} } = request.params;
      return this.call({ agent, task }, name, args as Args, context.mcpReq.signal);
    });
    return server;
  }

  /** False while the description of the tool waits for a person. */
  #known(tool: Target): Promise<boolean> {
    if (!tool.config.pinTools) return Promise.resolve(true);
    return this.#definitions.accepted(tool.listed.name, tool.definition);
  }

  /** The way of one tool call. If anything goes wrong before it is in the log, the call is not forwarded. */
  async call(from: From, tool: string, args: Args, signal: AbortSignal): Promise<CallToolResult> {
    const { agent } = from;
    try {
      return await this.#decided(from, tool, args, signal);
    } catch (error) {
      console.error(
        JSON.stringify({ level: "error", message: `call of ${tool} stopped: ${(error as Error).message}` }),
      );
      callsTotal.add(1, { agent, tool, result: "error" });
      return refusal("The gateway has a problem and could not record this call, so the call was not made.");
    }
  }

  async #decided({ agent, task }: From, tool: string, args: Args, signal: AbortSignal): Promise<CallToolResult> {
    const { config, db, logKey, upstreams } = this.#deps;
    const started = performance.now();
    const count = (result: string) => callsTotal.add(1, { agent, tool, result });

    const target = await upstreams.find(tool).catch(() => "away" as const);
    if (target === "away") return refusal("The server behind this tool cannot be reached. The call was not made.");
    if (!target) return refusal(`There is no tool called ${tool}.`);

    const decision = decide(config.rules, { agent, tool, args });
    const { action, rules } = decision;
    const argsHash = fingerprint(logKey, "args", `${tool}\n${canonical(args)}`);
    const call = { agent, tool, ...(task && { task }), args: mask(args), argsHash };
    const block = async (why: Partial<NewEntry>) => {
      await transaction(db, (tx) => append(tx, logKey, { ...call, event: "blocked", call: randomUUID(), ...why }));
      count("blocked");
    };

    if (!(await this.#known(target))) {
      await block({ detail: "the description of the tool waits for a person" });
      return refusal(
        "The description of this tool has changed or looks suspicious. The tool is off until a person accepts it.",
      );
    }
    if (action === "block") {
      await block({ rules: names(rules) });
      const why = rules.find((rule) => rule.reason)?.reason?.en;
      return refusal(`Blocked by the rule ${names(rules).join(", ")}.${why ? ` ${why}` : ""}`);
    }

    const spending: Spending = { agent, task, price: config.priceOf(tool), limits: config.limits };
    const stop = async (error: unknown) => {
      if (!(error instanceof LimitReached)) throw error;
      await block({ detail: error.message });
      return refusal(`Stopped: ${error.message}. The call was not made. Do not try again, tell your user.`);
    };

    let why = names(rules);
    if (action === "allow") {
      const id = randomUUID();
      let full: string | null;
      try {
        full = await inSpan("turnike allow", () => this.#allow(id, call, rules, spending));
      } catch (error) {
        return stop(error);
      }
      if (full === null) {
        count("allowed");
        const { result, ms } = await this.#forward(id, call, target, args);
        ownSeconds.record((performance.now() - started - ms) / 1000);
        return result;
      }
      why = [`${full} (daily limit reached)`];
    }

    try {
      await checkSpending(db, spending);
    } catch (error) {
      return stop(error);
    }
    const digest = canWait(decision) ? config.holds.digest : undefined;
    const hold = await openHold(db, logKey, { ...call, rules: why }, config.holds, digest);
    if (hold === "too many") {
      await block({ detail: "too many calls of this agent wait already" });
      return refusal("Too many of your calls already wait for a person. The call was not made.");
    }
    // The line says which gateway holds the open connection. The test that kills a pod looks for it.
    if (hold.status === "waiting") console.log(JSON.stringify({ message: "waiting", hold: hold.id, agent, tool }));
    const nobodyLooks = hold.digestAt !== null && hold.digestAt.getTime() > Date.now();
    const answered =
      hold.status === "waiting" && !nobodyLooks
        ? await inSpan("turnike wait for a person", () =>
            waitForAnswer(db, logKey, hold.id, config.holds.waitSeconds * 1000, signal),
          )
        : hold;

    // An agent that has gone would not hear the result, so nothing is done and the answer stays for its next try.
    if (signal.aborted) return refusal("The connection was closed.");
    if (answered.status === "approved") {
      let mine: boolean;
      try {
        mine = await useApproval(db, logKey, answered.id, { task, pay: (tx) => spend(tx, spending) });
      } catch (error) {
        return stop(error);
      }
      if (mine) {
        count("approved");
        return (await this.#forward(answered.id, call, target, args)).result;
      }
    }
    if (answered.status === "rejected" || answered.status === "expired") await markTold(db, answered.id);
    count(answered.status);
    return refusal(answerText(answered), answered);
  }

  /** Sends the call to the real server, once, checks the answer, and writes down how it ended. */
  async #forward(id: string, call: { agent: string; tool: string; argsHash: string }, target: Target, args: Args) {
    const { db, logKey } = this.#deps;
    const { agent, tool, argsHash } = call;
    const sent = performance.now();
    let result: CallToolResult;
    let end: Pick<NewEntry, "event" | "detail" | "found">;
    try {
      const { answer, found } = cleanAnswer(await target.call(args), target.config.answers);
      result = answer;
      end = {
        event: "finished",
        detail: result.isError ? "the tool reported an error" : "ok",
        ...(found.length > 0 && {
          found: found.slice(0, 10).map((one) => `${one.kind}: ${maskText(one.text).slice(0, 1_000)}`),
        }),
      };
      for (const { kind } of found) foundTotal.add(1, { tool, kind });
    } catch (error) {
      result = refusal("The server did not answer properly. It is not known whether the call was carried out.");
      end = { event: "failed", detail: (error as Error).message };
    }
    const ms = performance.now() - sent;
    forwardSeconds.record(ms / 1000, { tool });
    // The work is done. Without this entry the log shows a call that started and has no end, which is the truth.
    await transaction(db, (tx) => append(tx, logKey, { ...end, call: id, agent, tool, argsHash })).catch((error) =>
      console.error(
        JSON.stringify({ level: "error", message: `the end of call ${id} is not in the log: ${error.message}` }),
      ),
    );
    return { result, ms };
  }

  /**
   * Counts the daily limits of the rules and what the task has used, and writes the log entry, all of it or nothing.
   * Returns the rule whose limit is reached, or null. Throws LimitReached when the task may not do more.
   */
  async #allow(
    id: string,
    call: Omit<NewEntry, "event" | "call">,
    rules: Rule[],
    spending: Spending,
  ): Promise<string | null> {
    const { db, logKey } = this.#deps;
    const full = Symbol();
    let reached = "";
    try {
      await transaction(db, async (tx) => {
        for (const rule of rules) {
          if (rule.perDay && !(await countUse(tx, call.agent, rule.name, rule.perDay))) {
            reached = rule.name;
            throw full; // rolls back what the other rules counted
          }
        }
        await spend(tx, spending);
        await append(tx, logKey, { ...call, event: "allowed", call: id, rules: names(rules) });
      });
      return null;
    } catch (error) {
      if (error === full) return reached;
      throw error;
    }
  }
}

export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
