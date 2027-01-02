# Request baseline

`pnpm lab:baseline` measures where one streamed request spends its time, from
the client's request to the first text and to the settled charge, for free and
paid answers. It is a contributor tool: it uses the offline CLI end-to-end rig
(real `gyblos` seller and buyer processes, native Iroh on loopback, the local
payment-channel program, temporary homes), needs no funded wallet or engine and
never appears on the docs site. It changes no routing, payment or model
selection.

Use it to compare two commits on the same quiet machine. The CI budgets in
[request timing](request-timing.md#latency-baseline) stay the regression limits;
this tool sets none.

## Run it

```sh
pnpm lab:baseline --rounds 10 --repeats 3 --overhead 30
```

| Option                | Meaning                                                                    |
| --------------------- | -------------------------------------------------------------------------- |
| `--rounds`            | Independent rounds, each with new buyer homes (default 3).                 |
| `--repeats`           | Repeated answers on each path after its first (default 2).                 |
| `--overhead`          | Pairs of free answers with and without debug records (default 0).          |
| `--chain-read-ms`     | Simulated delay of every chain read (default 100).                         |
| `--seller-message-ms` | Simulated delay of every stream opened to a seller (default 50).           |
| `--engine-first-ms`   | Time the synthetic engine waits before its first text (default 20).        |
| `--engine-every-ms`   | Time between its texts (default 5).                                        |
| `--tokens`            | Texts in each answer, at least 2 (default 8).                              |
| `--json`              | The whole result with every sample, instead of the tables and the summary. |

The command exits with 1 when `problems` is not empty. Results with problems are
not evidence. Ctrl+C or SIGTERM closes its processes, removes their homes and
exits with 1 without a result. Run it alone on a quiet machine, and record the
commit: the result has the machine, Node version, host load and options, not the
commit.

The rig needs IPv6 loopback, like every native test.

## The paths

Each round starts one buyer for the free seller and one for the paid seller, and
alternates which goes first.

| Path          | What it is                                                    | Proof required                                                    |
| ------------- | ------------------------------------------------------------- | ----------------------------------------------------------------- |
| `free-first`  | First answer of a new buyer process, price zero               | No channel, no charge, no transaction                             |
| `free-repeat` | Later answers of that buyer; the reference for `Over free ms` | The same                                                          |
| `paid-open`   | First paid answer, which opens its channel                    | No channel before, an open one after, at least one transaction    |
| `paid-reuse`  | Later paid answers                                            | The same open channel before and after, and no transaction at all |

A request without its proof is a problem, so a second paid request never counts
as reuse by itself. Channels appear as `channel-1`, `channel-2`, never by their
address. `preparation` lists the chain reads, transactions and channel each
buyer made between its start and its first request, before any clock runs.

## The clocks

The client, the synthetic engine and the local chain run in one process, so
their marks share one monotonic clock and can be subtracted:

| Segment         | From                 | To                    |
| --------------- | -------------------- | --------------------- |
| `before-engine` | client sends         | engine gets the call  |
| `engine-wait`   | engine gets the call | engine's first text   |
| `return`        | engine's first text  | client's first text   |
| `stream`        | client's first text  | client's last text    |
| `finish`        | client's last text   | the response ends     |
| settled after   | the response ends    | the charge is settled |

The first five do not overlap and add up to the total. Settled means that the
buyer's channel record has no pending request and nothing reserved. It is read
every few milliseconds, so it is that precise.

The buyer phases come from the buyer's own [timing](request-timing.md) and
overlap: `channel-open` is inside `dispatch`, and `rpc-read` adds up reads that
can run together. Never add them. `clientMinusBuyerMs` is the client's time to
first text minus the buyer's `firstTextMs`. Both are durations, each from its
own clock.

`terminal` is a different start: from launching `gyblos buyer chat` from source
to its first printed text, process start included. It runs once per round, after
the free answers and from the same home. The installed package starts
differently.

These are not measured and have no value in the result: the seller's admission,
verification and queue as separate times, each journal write, the transport
handshake, and CPU time. They are inside `before-engine` and `finish`.

## The checks

`problems` names every request that did not finish, overhead answers included,
and every finished request where:

- the path's proof is missing, or the engine was called other than once;
- the buyer's `rpc-read` count is not the number of reads its process logged
  inside the request, or the chain received reads that no process logged;
- the client and the buyer disagree on the time to first text by more than 50
  ms;
- the channel total is not the previous total plus this charge, or the charge
  did not settle within ten seconds.

Answers end as `complete`, `tool-only`, `no-text`, `missing-usage`, `truncated`,
`error`, `refused`, `cancelled` or `timed-out`. Times use only complete answers,
and the count of every outcome is next to them. A role-only chunk, hidden
reasoning, a tool call and text have separate marks; only text is first text.

After each answer the tool waits one second plus the chain read delay before it
counts reads. The buyer makes one read in the background after every paid
answer, and this wait leaves it with its own request: it is in `Chain reads` and
not in `Reads inside the request`. The wait also keeps the buyer's own limit on
messages to one seller from slowing later answers. Requests sent faster than
this, as an agent can send them, meet that limit and are not measured here.

The seller's 15-second channel poll is set past the whole run, so it adds no
reads. The buyer's own background refresh still runs: on a channel in use for
more than about 15 seconds, one answer in each such period shows a few more
`Chain reads`. They are not part of the request's time.

## Read the result

Each cell is the median, the range and the number of samples. A p95 appears only
from 100 samples. `unknown` means that it was not measured, never zero.
`Over free ms` is each answer minus the median `free-repeat` answer of its own
round.

To count the waits that really delay the first text, change one delay at a time:

```sh
pnpm lab:baseline --chain-read-ms 0 --seller-message-ms 0
pnpm lab:baseline --chain-read-ms 100 --seller-message-ms 0
pnpm lab:baseline --chain-read-ms 0 --seller-message-ms 50
```

The increase over the first run, divided by the delay, is the number of waits
one after another. The run without delays is the cost of this code and the local
machine.

`overhead` alternates two buyers of the same free seller, one that records each
request at `debug` and one at the default level, and takes the difference of
each pair. The timer itself is always on, so its own cost is in both. They are
two buyers with two homes, so a difference between homes is in the result too.

The local chain confirms a transaction at once, and the engine is synthetic. The
result says nothing about the speed of mainnet, a real engine or a GPU.

## Tests

- `tests/lab/request-baseline-observer.test.ts`: the client's marks and outcomes
  against fixed streams with known delays.
- `tests/lab/request-baseline-report.test.ts`: segments, proofs, paired
  differences, small samples, the charge checks and the option limits.
- `tests/lab/request-baseline.test.ts`: one round through the real processes,
  repeated paid answers, and a stopped run.
- `tests/buyer-http-diagnostics.test.ts` and `tests/request-timing.test.ts`: a
  failing diagnostic sink or clock changes nothing in the request.
