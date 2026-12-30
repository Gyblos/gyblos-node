# Request timing

Per-request phase timing for the buyer. It measures where one chat request
spends its time: catalog, quotes, channel checks and opening, dispatch, first
byte, generation and close. It is measurement only: it never changes routing,
payment, admission, retry, cancellation or deadlines, and a failing observer
changes nothing.

## What is recorded

Each buyer chat request seals one `timing` block when it finishes, on its
`buyer-http` terminal record (component `buyer-http`, operation `chat`). The
block holds integers and closed values as the buyer writes them. The parser
checks only the token syntax of `transport`:

- `totalMs`: from the start of the buyer's request handler to the seal.
- `firstTextMs`: from the same start to the first answer text, when the answer
  delivered one. It is the time to first text. The total minus the `generation`
  and `close` steps gives it again, to within two milliseconds: each step is
  floored to whole milliseconds, and the derived value subtracts two of them.
- `transport` records the execution path as `iroh-direct`, `iroh-relay`, `https`
  or `unknown`. Only `iroh-relay` carries `relay` (`na1`, `na2` or `other`).
- `steps`: each entry has `phase`, `code`, `durationMs`, and optionally `index`
  (the quote candidate, from 1) and `count` (calls summed into one step, such as
  RPC reads).

Step codes are `STEP_OK`, `STEP_FAILED`, `STEP_ABORTED` and `STEP_TIMEOUT`.

| Phase           | Measures                                                                                                   |
| --------------- | ---------------------------------------------------------------------------------------------------------- |
| `catalog`       | the discovery index read, when the request reads one                                                       |
| `connect-iroh`  | one new Iroh connection attempt, with its own duration and step code                                       |
| `connect-https` | one new authenticated HTTPS connection attempt, with its own duration and step code                        |
| `quote`         | one quote per candidate seller (`index`)                                                                   |
| `quote-winner`  | the whole quote race, until a winner is chosen or none is                                                  |
| `channel-check` | the channel status reads of the buyer's observer                                                           |
| `rpc-read`      | every Solana RPC read the buyer makes inside the request (`count`, summed `durationMs`)                    |
| `channel-open`  | the open step of every paid request; long only when a channel is really opened                             |
| `dispatch`      | from the winner to the hand-off to the transport; includes `channel-open` when the request opens a channel |
| `first-byte`    | from dispatch to the first byte of the answer, or to its last when the answer has no text                  |
| `generation`    | from the first byte to the last                                                                            |
| `close`         | from the latest boundary to the seal; on a failure it locates where it failed                              |

A reused connection has no new connection step. These steps share the 24-step
limit and can overlap a quote or dispatch. Do not add them to the total. Two
connection attempts can precede one execution. Their codes describe the
connection, never the number of answers or charges. Only local buyer diagnostics
and `--timing` distinguish the attempts.
[Public route metrics](metrics-collector.md) group HTTPS under `unknown`,
alongside requests without a known route.

A non-streamed answer arrives whole, so its first byte is its last. Block mode
marks its first and last text the same way as a whole-response answer.

## How to measure a run

1. Run `gyblos buyer chat --timing`. After each answer it prints one `Timing:`
   line. With `--json`, the answer document carries `data.timing` (`null` if it
   did not arrive within two seconds). A failed turn carries it in
   `detail.timing`. The flag works at any diagnostics level.
2. To keep the records locally, set `level = "debug"` under `[diagnostics]` in
   the buyer's `config.toml`. Failed requests are recorded at the default `warn`
   level with their timing; successful ones need `debug`. Then read them with:

   ```sh
   gyblos logs --role buyer --json --component buyer-http --operation chat
   ```

Records stay in `<GYBLOS_HOME>/buyer/diagnostics/` and follow the usual bounds
in [diagnostics.md](diagnostics.md). One reading leaves the machine: a streamed
answer's time to first text, read with `RequestTimer.elapsedTo`, is the
`firstTextMs` of the buyer's uploaded observation
([telemetry.md](telemetry.md)).

## Reading the phases

- A large `quote-winner` with `quote` steps of similar length means the slowest
  candidates set the pace.
- A long `dispatch` includes `channel-open` when the request opened a channel.
  Check `connect-iroh` and `connect-https` separately. Dispatch also includes
  other local preparation and cannot isolate transport latency by itself.
- `first-byte` is the wait for the first byte of the answer after dispatch,
  including the seller's work before it streams. An answer with no text ends it
  at its last byte. `generation` is the streaming time from the first byte to
  the last.
- `rpc-read` with a high `count` means the buyer read the chain many times for
  one request, in the channel checks, the channel open, the settlement reconcile
  or the opening wait. Each attempt of a read that is asked again counts. The
  duration adds up every read, and some reads are sent together, so it can be
  longer than the time the request waited for them.

## Limits

- Retries and failovers overwrite the marks: the last attempt is what is
  recorded, and a new winner resets the attempt marks. A free request marks its
  winner again when the attempt starts, so its `dispatch` starts there.
- A request keeps at most 24 steps. The parser accepts a timing block of up to
  about 2.9 KB. The buyer writes at most about 2.0 KB, and a typical paid block
  is about 0.5 KB; the record's other fields share the 4096-byte private log
  record budget. The first 20 recorded steps are kept in order. The four derived
  steps (`dispatch`, `first-byte`, `generation`, `close`) use the last four
  places; `close` is always present, and the others when their marks exist.
- `catalog` appears only when the request reads a discovery index.
- `channel-check` times the status reads, not the snapshots.
- `relay` is the position of the relay in the built-in relay list
  (`IROH_RELAYS`), not its name.
- `--timing` waits up to two seconds after each answer for its timing. A timing
  that arrives after that wait is dropped, unless it arrives after the next turn
  has begun. The mailbox has no request id, so that case is not excluded until
  timings carry their request id.
- The signed buyer receipt's `observed` block is unchanged. It starts after
  selection, so its numbers differ from this timing.

## Latency baseline

`tests/lab/cli-e2e-request-latency.test.ts` runs a free, a cold paid (opens its
channel) and a warm paid answer through the real CLI. Every chain read costs a
fixed simulated delay, and every stream a process opens to a seller waits a
fixed delay. For each answer it checks that `rpc-read` counts every chain read
the buyer made inside the request, and holds the buyer's reads and the reads of
every process to a recorded budget. Shard load on a shared CI runner slows every
answer, so time is checked within the run: the free answer, which makes no chain
read, is the reference, each paid answer's time to first text stays within its
budget past it, and the warm answer is faster than the cold one. The free answer
keeps only a loose ceiling, several times the slowest CI run, that catches a
wait added to every answer. The delays are constants in the test and the budgets
in `tests/support/cli-e2e-latency-budget.ts`; a change that makes an answer
slower or adds reads must raise its budget in the same change, with the reason.
The chain reads counted there are every read of every process (buyer and
seller). Each process logs its own reads, and every counted read must be one the
buyer or a seller logged. While a channel is open, the seller polls it with 8
reads every 15 s (its closing read and the account cache refresh after it); an
idle seller makes none. Whether a poll landed inside a measured chat depended on
when the chat ran relative to the poll timer, which starts when the channel
opens. The test sets the poll interval past its whole run, which also stretches
the buyer's background refresh that a one-request chat never uses, so the counts
are exact: 36 for the cold answer (15 buyer, one of them after the answer, and
21 seller) and 8 for the warm one (all buyer, none from the seller). The buyer's
timing counts only its own reads. Seller reads are not on the seller's timing
yet, so the seller cannot report them as a request timing.

## Privacy and tests

The timing block never carries a prompt, an answer, a key, an endpoint, an
address or an error message; parsing drops any other field. Tests:

- `tests/request-timing.test.ts`: marks, derived steps, tallies, closed codes,
  the time to first text and the parser.
- `tests/batch-block-timing.test.ts`: block mode marks its first and last text.
- `tests/buyer-request-phases.test.ts`: quote race, relay labels and RPC
  tallies, with an injected clock.
- `tests/buyer-request-timing.test.ts`: one timing per request, shared by the
  record and the observer; canary-free on success and failure.
- `tests/buyer-chat-timing.test.ts`: the `--timing` output and the turn mailbox.
- `tests/buyer-first-text.test.ts`: `elapsedTo` and the time to first text on
  buyer observations.
- `tests/lab/cli-e2e-request-timing.test.ts`: a free and a paid answer through
  the real CLI.
