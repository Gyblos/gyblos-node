# ADR 0032: Keep chain reads off the warm paid request path

- Status: Proposed
- Date: 2026-12-20
- Owners: Gyblos maintainers
- Supersedes: the per-request settlement reconcile and the per-request genesis
  check of [ADR 0022](0022-paid-warm-chain-read-budget.md)
- Scope: the payment layer only. Control connection reuse, quote reuse and
  background catalog refresh are selection-layer work in #1415 and are not
  decided here.

## Context

A paid request on an open channel makes chain reads before its answer. ADR 0022
bounded them to 12 per request (buyer 8, seller 4, inferred from the code path).
The lab latency baseline of [request timing](../request-timing.md) measured 18
chain reads per warm request on develop, 14 of them on the buyer, and 2.41 to
2.85 s to the first answer. The buyer's reuse window (1 s) expires between two
asks a human makes, so the reuse does not cover real use.

Every read is an RPC request to a public endpoint with a per-IP limit (HTTP
429, retried within a bounded wait). Each read at finalized commitment also adds
the finality delay to the request path.

A chain read before the answer protects neither side against what matters:

- Money leaves a channel only through four paths. Opening is verified on chain
  by both sides. The seller settles or closes and the buyer verifies that at
  finalized commitment. The buyer forces an exit: `request_close` (payer only)
  starts a grace period, then anyone may `seal` once it has elapsed by chain
  time (the grace period plus `graceMarginSeconds` of 5 s), then `distribute`
  pays what was settled and `reclaim` refunds the rest
  (`packages/x402-upto-metered`, `withdraw-instructions.ts`). Expiry is known
  from the signed terms.
- The seller's protection against a forced exit is the grace period, not a
  read per request: the withdraw delay is 900 s (`withdrawDelaySeconds`, in
  `packages/config/src/batch-session.ts`), and the seller already observes
  closing state in its 15 s poll (`BATCH_SESSION_DEFAULTS.pollMs`, which runs
  `tickBatch`).
- Vouchers are cumulative, never above the deposit, and checked locally.

The seller's settle and close are not encoded in `packages/x402-upto-metered`.
In this repository the seller signs a close authorization with
`signCloseAuthorization` from `@x402/svm` and submits it through the
facilitator's `settle` (`packages/payments-upto/src/batch-session-close.ts`).
The program-side handler for that settle is not in this repository. The
security review confirms that the four paths above, with the seller's settle
included, are the only ways funds leave a channel.

## Decision

### Buyer

- A warm paid request makes no chain read before dispatch. The decision uses
  the local journal, written by a single writer under the runtime lock, and the
  latest accepted voucher. The channel status comes from the last successful
  background check.
- The background check reads the channel status and the genesis hash every
  `BUYER_CHANNEL_OBSERVATION.backgroundMs` (a proposed 15 s, the seller's poll
  interval) while a paid session is in use. It runs with the same RPC timeout
  as today.
- The settlement reconcile moves to after the answer. A channel the reconcile
  proves closed or settled is not used for the next request.
- The buyer falls back to today's pre-request check, unchanged, when:
  - the process has restarted (no background result in memory);
  - the last background check failed; or
  - the last successful background check is older than
    `BUYER_CHANNEL_OBSERVATION.staleMs` (a proposed 60 s).

### Seller

- A paid request makes no chain read before its answer. The seller uses the
  channel state cached by its 15 s poll and the mint, cached for the process.
  The four voucher reads of ADR 0022 move to that cache.
- Expiry is checked on every request against the signed terms and the local
  clock.
- The seller stops accepting paid work when it has no successful chain read for
  `SELLER_CHAIN_STALE_MS` (a proposed 300 s). That bound is well below the 900 s
  withdraw delay, so a buyer's `request_close` is seen and settled inside the
  grace period.
- Chain reads run outside the reserve lock.

### Unchanged

- Uncertain payments block further calls until reconciled.
- ADR 0011 absence proofs.
- The finalized proof before renewal or close.
- The RPC trust root (ADR 0021).
- The opening verification.

## Safety argument

- Buyer forced exit: the seller settles every voucher it accepted before the
  grace period ends, because it observes closing within one poll (15 s) and the
  grace period is 900 s. Its answers are paid by those vouchers, so it collects
  everything owed.
- Seller early settle (a modified seller): the buyer detects it at the next
  background check or after the answer that follows. The in-flight request is
  delivered and billed at its price, and no later request goes to that channel.
  The retirement rules for such a seller are unchanged.
- Seller RPC outage: after `SELLER_CHAIN_STALE_MS` without a successful read,
  the seller refuses paid work. Its cached state can be at most that old when
  it refuses. A seller whose RPC is down cannot submit its own settle either, so
  the outage does not add a new way to lose funds.
- Buyer RPC outage or stale background check: the buyer runs the pre-request
  check, as today.
- A changed genesis hash: the RPC URL is pinned (ADR 0021). A changed genesis
  is refused at the next background check, or at the next pre-request check
  after a fallback. Between those, the warm path uses the genesis read by the
  last background check. The security review confirms this window is acceptable.

## Consequences

- A warm paid request on an open channel makes 0 chain reads before its answer
  and at most 1 after it. The lab test `tests/lab/paid-warm-rpc-budget.test.ts`
  asserts 12 reads per warm ask today (ADR 0022). This ADR changes it to 0
  before the answer and at most 1 after, so any new read before the answer
  fails it.
- A seller's settle or close is seen up to one background interval (15 s) later
  than a fresh read would show it, and the buyer sees it after the answer.
- The background check adds RPC reads while a paid session is in use. Idle
  buyers make none.
- A seller that loses its RPC for more than 5 minutes stops serving paid work.
  This is a new refusal; it is reported as a diagnostic with a catalogued code.
- The chain-read budget numbers (0 before, at most 1 after) replace ADR 0022's
  12 and its genesis-per-request rule. The rejected alternative of caching the
  genesis check per observer, from ADR 0022, is now the decision for the warm
  path only, bounded by the background interval and the stale bound.

## Open points for review

- The buyer background interval (15 s) and stale bound (60 s) are proposals.
  The founder confirms them before the production change.
- The seller's stale bound (300 s) follows the issue. The security review
  confirms it against the grace period and the seller's settle latency.
- The security review locates the program-side handler for the seller's settle
  (see Context) and confirms the four exit paths against it.
