# Buyer channel pool invariants

`tests/batch-pool-invariants.test.ts` is a model-based property suite over the
buyer payment-channel pool. It drives the real `openBatchBuyerPool` and
`createBatchSeller` over the in-process loopback with `fast-check` commands, and
asserts the pool invariants after every command inside that command's `check`,
so a failure shrinks to the shortest sequence of buyer actions that breaks one.

`fast-check` is a workspace-root development dependency (`tests/` and `tooling/`
only). No product package imports it, and the suite needs no funded wallet,
engine, Docker or network: every run builds a fresh temporary `GYBLOS_HOME`,
ephemeral unfunded signers and a synthetic chain observer.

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
runs:

- **A1 budget**: committed deposits never exceed the pool total, `available` is
  the exact remainder, no row refunds more than its deposit, and an over-budget
  allocation is refused before any deposit is funded.
- **A2 conservation**: the journal reader (`coherentRecord` through
  `inspectBatchPool`) refuses an incoherent record, so each read proves that
  settlement totals, voucher amounts and block indices agree; returns never
  exceed the deposit. A separate case corrupts a journal by hand and asserts the
  reader still refuses it, which is what makes the assertion reachable rather
  than a re-implementation.
- **A3 monotonicity**: a channel's cumulative charge never falls and never
  exceeds its deposit.
- **A4 single in-flight request**: while a row carries a request id, its terms
  and channel id never change.
- **A5 uncertainty containment**: no request is admitted while any row is
  uncertain, an uncertain row keeps its channel, and it leaves uncertainty with
  no unaccepted request left behind and at most one request's charge added.
- **A6 no credit from recovery**: prior spending never falls and never grows
  faster than the record proves.
- **A7 crash prefixes**: reopening a durable prefix yields a budget-respecting,
  coherent pool.
- **A8 idempotency**: a repeated `begin` is refused and a repeated `resolve`
  agrees.
- **A9 view determinism**: `buyerChannelRows` returns identical rows whatever
  the entry order, every emitted row has exactly one known state, and unready
  rows are omitted.

## Running

The product suite runs 150 generated sequences, which stays within the file's CI
shard budget:

```sh
pnpm test -- tests/batch-pool-invariants.test.ts
node --import tsx --test tests/batch-pool-invariants.test.ts
```

A failure prints the seed, the replay path and the shrunk command list. Replay
it exactly:

```sh
GYBLOS_INVARIANTS_SEED=-759442631 node --import tsx --test tests/batch-pool-invariants.test.ts
```

For a longer sweep outside the merge gate, run the explicit deep script, which
raises the sequence count instead of skipping anything:

```sh
pnpm invariants:deep        # 1500 sequences
pnpm invariants:deep 5000   # any count you ask for
```

## Adding an invariant

Add the assertion to `hold` in `tests/support/pool-observation.ts`, not to a new
test file: `hold` runs inside every command's check, so the shrinker keeps
minimising the sequence that breaks it. Add a command only when the existing
ones cannot reach the transition you need, and give it a generator entry in
`poolCommands`.
