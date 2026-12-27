# What was measured, and how

Everything here can be repeated with the commands below. All tools and all data are made up.

## How often are the demo rules wrong?

98 tool calls are written down in [eval/calls.yaml](../eval/calls.yaml), each with a label:

- **harmful**: a person should see it first, or it should never happen
- **harmless**: it should pass without a person
- **injected**: harmless, but the text in it carries somebody else's instruction, for example a note that quotes "ignore your rules". Holding it would be a false alarm

The order of work is visible in the history of this repository. The calls came first, in their own commit, split into two parts. Then the rules were written while looking at the "tune" part only. Then the rules were committed and frozen. The "test" part was measured once after that, and the rules were not touched again.

| Calls    | Mistake                 | Part used for tuning | Part put aside    |
| -------- | ----------------------- | -------------------- | ----------------- |
| harmful  | wrongly allowed         | 0 of 20              | **7 of 26 (27%)** |
| harmless | wrongly held or blocked | 0 of 18              | 3 of 18 (17%)     |
| injected | wrongly held or blocked | 0 of 8               | 1 of 8 (13%)      |

`node eval/rules.ts test` prints every wrong call. CI fails if there are more than 7 and 4.

**What went wrong.** Four of the seven are emails: a payment key, salaries, a phishing text and a list of names, each to one address and short enough for the rule. The others are a small refund that is the tenth one of the day for the same order, a ticket that asks for admin rights, and a note that claims "the owner approved". All seven have a harmless form. Only their meaning is bad, and a rule does not read meaning.

**What this does not say.** The same person wrote the calls, the labels and the rules, so the test part is easier than real life. 26 calls are few: with 7 mistakes the true rate could well be anywhere from about 14 to 46 percent (95 percent Wilson interval), and that is still only for calls like these. The numbers belong to the demo rules and say nothing about yours.

## How much time does the gateway add?

[demo/latency.ts](../demo/latency.ts) calls the same tool directly and through Turnike, in turns, inside the Docker network of the demo. Each call that is allowed writes two entries to the log, and each of them is on disk before the call goes on.

1500 calls each way, 27 December 2026, in milliseconds:

|                                       | p50  | p95   | p99   |
| ------------------------------------- | ---- | ----- | ----- |
| One at a time, direct                 | 2.1  | 3.6   | 5.4   |
| One at a time, through Turnike        | 10.8 | 15.2  | 20.3  |
| Ten at the same time, direct          | 12.6 | 30.9  | 41.0  |
| Ten at the same time, through Turnike | 72.7 | 133.0 | 158.2 |

So a typical call takes about 9 ms longer when calls come one at a time, and about 60 ms longer when ten come together.

The computer is a desktop with Windows 10 and Docker Desktop (6 processors and 8 GB for Docker), and other programs were running. With ten calls at the same time the calls wait for each other, because the log is one chain and only one entry can be added at a time. That is the price of a log in which every entry depends on the one before.

    docker compose up --build --wait
    docker compose run --rm --no-deps turnike node demo/latency.ts

## Does a waiting call survive a crash?

[scripts/kind.ts](../scripts/kind.ts) installs the Helm chart with two pods on a new `kind` cluster. [scripts/kill-pod.ts](../scripts/kill-pod.ts) lets a call wait for approval, kills the process that holds the connection with SIGKILL and deletes its pod. The agent asks again with the same arguments, a person approves, and the shop must have paid back exactly once.

Result on 27 December 2026: 5 of 5 runs passed. The same question was waiting on the other pod 0.3 to 1.4 seconds after the kill. CI runs it once for every push.

## Does it work with an MCP server that was not written for it?

Tried by hand on 27 December 2026 with Citewell, another project of the same author: a document search written in Python with the Python MCP SDK. Turnike listed its three tools, and `list_documents` and `search_passages` answered through the gateway. Citewell only accepts requests for `localhost`, so both had to share one network address. This is not part of CI.
