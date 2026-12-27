import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { agent, answer, signIn, until, waitingCall } from "./smoke.ts";

// A call waits for a person, and the pod that holds the open connection dies without a warning. The question must
// survive, the approval must count, and the money must be paid back exactly once.

const kubectl = (...args: string[]) => execFileSync("kubectl", args, { encoding: "utf8" });
const turnikePods = "app.kubernetes.io/name=turnike";
const token = "demo-token-of-support-bot";
const tool = "shop__refund_order";
const amount = 500_000 + (Date.now() % 100_000);
const refund = { name: tool, arguments: { orderId: "A-1002", amount, currency: "TRY" } };

const { browser } = await signIn("ayse", "demo-ayse");
const first = await agent(token);
const lost = first.callTool(refund).then(
  () => "answered",
  () => "connection lost",
);
const before = await waitingCall(browser, tool, "amount", amount);

const line = kubectl("logs", "-l", turnikePods, "--prefix", "--tail=-1")
  .split("\n")
  .find((text) => text.includes(before.id));
const pod = /^\[pod\/([^/]+)\//.exec(line ?? "")?.[1];
assert(pod, "no pod says that it holds this call");

// SIGKILL from the node: the process cannot say goodbye. Deleting the pod alone would let it close its connections.
const container = kubectl("get", "pod", pod, "-o", "jsonpath={.status.containerStatuses[0].containerID}");
const inspect = ["inspect", "-o", "go-template", "--template", "{{.info.pid}}", container.replace("containerd://", "")];
const pid = execFileSync("docker", ["exec", "turnike-control-plane", "crictl", ...inspect], { encoding: "utf8" });
const killed = Date.now();
execFileSync("docker", ["exec", "turnike-control-plane", "kill", "-9", pid.trim()]);
kubectl("delete", "pod", pod, "--force", "--grace-period=0");
assert.equal(await lost, "connection lost");
console.log(`ok  killed ${pod} while the call waited, the agent lost its connection`);

// The agent asks again with the same arguments, as every agent is told to do.
const second = await until("another pod", 30, async () => {
  const client = await agent(token);
  await client.listTools();
  return client;
});
const pending = second.callTool(refund);
const after = await waitingCall(browser, tool, "amount", amount);
assert.equal(after.id, before.id);
console.log(`ok  the same question waits on another pod, ${((Date.now() - killed) / 1000).toFixed(1)} seconds later`);

assert.equal(await answer(browser, after, "approve", "after the crash"), 200);
const result = await pending;
assert(!result.isError, JSON.stringify(result.content));

const done = JSON.parse(kubectl("exec", "deployment/shop", "--", "wget", "-qO-", "http://127.0.0.1:8080/done")) as {
  args: { amount?: number };
}[];
assert.equal(done.filter((call) => call.args.amount === amount).length, 1);
console.log("ok  approved, and the shop paid back exactly once");

console.log(`ok  ${kubectl("exec", "deployment/turnike", "--", "node", "src/cli.ts", "verify").split("\n")[0]}`);
await second.close();
process.exit(0);
