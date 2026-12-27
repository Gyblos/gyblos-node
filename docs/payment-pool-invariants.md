# Buyer channel pool invariants

`tests/batch-pool-invariants.test.ts` is a model-based property suite over the
buyer payment-channel pool. It drives the real `openBatchBuyerPool` and
`createBatchSeller` over the in-process loopback with `fast-check` commands, and
checks the pool invariants inside each command right after its step, so a
failure shrinks to the shortest sequence of buyer actions that breaks one.

`fast-check` is a workspace-root development dependency (`tests/` only). No
product package imports it, and the suite needs no funded wallet, engine, Docker
or network: every run builds a fresh temporary `GYBLOS_HOME`, ephemeral unfunded
signers and a synthetic chain observer.

## What it drives

Each generated sequence is a list of commands taken from the same generator
table:

| Command                       | Effect                                                          |
| ----------------------------- | --------------------------------------------------------------- |
| `execute(seller, request)`    | One paid request: open if needed, begin, charge, accept         |
| `interrupt(seller, request)`  | The same, with the seller's acceptance failing (uncertainty)    |
| `settle()` / `reconcile()`    | Buyer-wide settlement and recovery                              |
| `close-channel(seller)`       | One seller's channel is closed and withdrawn                    |
| `renew(seller, retire, +ms)`  | Pool-level renewal, retiring or replacing the generation        |
| `observation(seller, answer)` | The synthetic chain observer answers settled or absent          |
| `tick(ms)`                    | The injected clock advances by the given duration               |
| `restart()`                   | The buyer and its pool are dropped and reopened                 |
| `crash(prefix n)`             | The buyer's durable state rewinds to snapshot `n`, then reopens |
| `repeat-begin(seller)`        | The same durable intent is offered twice                        |
| `allocate-over-budget()`      | An allocation above the remaining budget must be refused        |

## What it asserts

Every command checks the durable pool and the derived channel view after it
runs, except `crash`, which checks A7 and the budget on the reopened prefix. Two
kinds of assertion appear below: the reader (`inspectBatchPool` and `poolChild`,
which refuse an incoherent or row-mismatched journal) is evidence; comparisons
such as `available`, `refundedAtomic` and the emitted states are cheap guards
that a reader already enforces, kept so a regression names the broken value
instead of surfacing as a refusal.

- **A1 budget**: committed deposits never exceed the pool total, `available` is
  the exact remainder, no row refunds more than its deposit (the model never
  recharges a channel; the reader itself only requires the refund to equal the
  one in the closed journal), and an over-budget allocation is refused before
  any deposit is funded.
- **A2 conservation**: the journal reader (`coherentRecord` through
  `inspectBatchPool`) refuses an incoherent record, so each read proves that
  settlement totals, voucher amounts and block indices agree, and that the row
  still matches its child journal. A separate case corrupts a journal by hand
  and asserts the read path still refuses it, which is what makes the assertion
  reachable rather than a re-implementation.
- **A3 monotonicity**: a channel's cumulative charge never falls, never exceeds
  its deposit, and one request adds exactly one observed charge.
- **A4 single in-flight request**: while a row carries a request id, its terms
  and channel id never change.
- **A5 uncertainty containment**: an uncertain row keeps its channel, leaves
  uncertainty with no unaccepted request left behind, and gains either nothing
  or exactly one request's charge. A single request can reconcile a restored
  channel and then replace it. The funding callback captures the old row before
  replacement. It must show the original channel settled, the refund recorded
  and no pending request. The new row must carry the exact settled charge into
  prior spending. Admission is gated upstream, per seller, by `unresolved()`, so
  the suite asserts that gate's effect rather than the gate itself.
- **A6 no credit from recovery**: prior spending never falls and never grows
  faster than the record proves: a settled generation contributes its settlement
  charge, an unsettled retired one its cumulative charge.
- **A7 crash prefixes**: reopening a durable prefix yields a budget-respecting,
  coherent pool. The rewind happens between commands with the buyer shut down,
  so it models a process that died there, not a torn write.
- **A8 idempotency**: a repeated `begin` is refused, a repeated `resolve`
  agrees, and a request id that was charged once is never admitted again.
- **A9 view determinism**: `buyerChannelRows` returns identical rows for the
  pool entries and for the same entries reversed, and every emitted row has one
  state from `BUYER_CHANNEL_STATES`.

## Running

The product suite runs 150 generated sequences, which stays within the file's CI
shard budget:

```sh
node --import tsx --test tests/batch-pool-invariants.test.ts
```

A failure prints the seed, the replay path and the shrunk command list. Replay
it exactly:

```sh
GYBLOS_INVARIANTS_SEED=-759442631 node --import tsx --test tests/batch-pool-invariants.test.ts
```

The suite learns one request's charge from the first admitted request and then
requires every later admission to add exactly that charge, so it assumes every
quote in the fixture is priced the same. A fixture that prices requests
differently has to teach `hold` the per-request amount instead of reusing the
first one.

A tick stops one millisecond before the earliest channel expiry and never moves
the clock backwards, so the buyer's background expiry sweep never finds an
expired channel behind a command's back. A tick can therefore land on `expiring`
in the ten minutes before an expiry but never on `expired`; `returning` appears
while a close is in flight, and a channel closed by `close-channel()` can still
be swept, which the checks treat as a legitimate concurrent withdrawal.

For a longer sweep outside the merge gate, run the explicit deep script, which
raises the sequence count instead of skipping anything:

```sh
pnpm invariants:deep        # 1500 sequences
pnpm invariants:deep 5000   # any count you ask for
```

## Adding an invariant

Add the assertion to `hold` in `tests/support/pool-observation.ts`, not to a new
test file: `hold` runs after every command's step, so the shrinker keeps
minimising the sequence that breaks it. Add a command in
`tests/support/pool-steps.ts` only when the existing ones cannot reach the
transition you need, and give it a generator entry in `poolCommands`.
