# ADR 0033: Keep chain reads off the warm paid request path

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

Every read is an RPC request to a public endpoint with a per-IP limit (HTTP 429,
retried within a bounded wait). Each read at finalized commitment also adds the
finality delay to the request path.

A chain read before the answer protects neither side against what matters:

- Funds move in and out of a channel only through these instructions, as the
  `@x402/svm` 2.34.0 client encodes them: `open` and `topUp` move funds in;
  `settle` and `settleAndSeal` only record the settled amount and seal;
  `distribute` is the only out-flow, paying the settled amount by the splits and
  refunding the rest to the payer (a share whose token account is missing or
  frozen goes to the program treasury); `reclaim` returns the channel's rent.
  The seller's close is `settleAndSeal` plus `distribute` in one transaction,
  after the facilitator checks the seller's close authorization off chain
  (`packages/payments-upto/src/batch-session-close.ts`). A buyer's forced exit
  is `request_close` (payer only), then anyone may `seal` once
  `closureStartedAt + gracePeriod` has passed by chain time, then `distribute`
  (`packages/x402-upto-metered/src/withdraw-instructions.ts`; the 5 s
  `graceMarginSeconds` is the Gyblos client's own margin, not a program rule).
  Expiry is known from the signed terms.
- The seller's protection against a forced exit is the grace period, not a read
  per request: the seller refuses terms with a withdraw delay under 900 s
  (`packages/node/src/seller-sessions.ts`, `withdrawDelaySeconds` in
  `packages/config/src/batch-session.ts`), and it already observes closing state
  in its 15 s poll (`BATCH_SESSION_DEFAULTS.pollMs`, which runs `tickBatch`).
- Vouchers are cumulative, never above the deposit, and checked locally. In
  client mode a settle needs the payer authorizer's voucher signature, and the
  buyer signs only after it verifies a bill.

These paths are verified against the SDK client only. The program binary and its
source are not in this repository, so the program-side handlers, including
whether any other instruction moves funds, are not verified.

## Decision

### Buyer

- A warm paid request makes no chain read before dispatch. The decision uses the
  local journal, written by a single writer under the runtime lock, and the
  latest accepted voucher. The channel status comes from the last successful
  background check.
- The background check reads the channel status and the genesis hash every
  `BUYER_CHANNEL_OBSERVATION.backgroundMs` (15 s, the seller's poll interval)
  while a paid session is in use. It runs with the same RPC timeout as today.
- The settlement reconcile moves to after the answer. A channel the reconcile
  proves closed or settled is not used for the next request.
- The buyer falls back to today's pre-request check, unchanged, when:
  - the process has restarted (no background result in memory);
  - the last background check failed; or
  - the last successful background check is older than
    `BUYER_CHANNEL_OBSERVATION.staleMs` (60 s).

### Seller

- A paid request makes no chain read before its answer. The seller uses the
  channel state cached by its 15 s poll and the mint, cached for the process.
  The four voucher reads of ADR 0022 move to that cache.
- Expiry is checked on every request against the signed terms and the local
  clock.
- The seller stops accepting paid work when it has no successful chain read for
  `SELLER_CHAIN_STALE_MS` (300 s). The bound resets only on a successful read of
  this channel's status, and it is checked at admission and again at each block
  reserve. A block accept past the bound still records the voucher the buyer
  signed for delivered work, and only the next block is refused.
- The closing read moves out of the reserve lock. Freezing the highest voucher
  and submitting the close stay serialized with reserve, and the seller's seal
  must land before `closureStartedAt + gracePeriod` by its local clock.

### Unchanged

- Uncertain payments block further calls until reconciled.
- ADR 0011 absence proofs.
- The finalized proof before renewal or close.
- The RPC trust root (ADR 0021).
- The opening verification.

## Safety argument

- Buyer forced exit: with a healthy RPC the seller sees closing within one poll
  (15 s). A close attempt takes four or five operations of at most 20 s each,
  and failed attempts retry every 15 s, so the 900 s grace period leaves room
  for several attempts. Its answers are paid by the vouchers it settles, so it
  collects everything owed.
- The 300 s bound does not guarantee that settlement: if the seller's RPC stays
  down past the deadline nothing is settled, as today. What the bound limits is
  the work served without a read: at most 300 s plus in-flight work. In the
  worst case the last read lands just before `request_close`, and the seller
  still has about 600 s after it stops serving to recover and settle.
- Seller early settle (a modified seller): the buyer detects it at the next
  background check or after the answer that follows. The in-flight request is
  delivered and billed at its price, and no later request goes to that channel.
  The buyer loses nothing beyond the delivered work it signed for: the rest is
  refunded by `distribute`, and vouchers signed after a seal cannot be settled.
  A stale status (up to 60 s) costs availability and can leave the journal's
  spend figure too high, but it costs no funds. A failed post-answer reconcile
  forces the pre-request check on the next request. The retirement rules for
  such a seller are unchanged.
- Seller RPC outage: after `SELLER_CHAIN_STALE_MS` without a successful read,
  the seller refuses paid work. Its cached state can be at most that old when it
  refuses. A seller whose RPC is down cannot submit its own settle either, so
  the outage adds no new way to lose channel funds. The seller can still lose up
  to 300 s of work it served but could not settle.
- Buyer RPC outage or stale background check: the buyer runs the pre-request
  check, as today.
- A changed genesis hash: the RPC URL is fixed for the process and must be https
  or loopback (ADR 0021). The warm path reads nothing, and the background check
  reads the genesis and the status together. The post-answer reconcile is the
  one read that uses the cached genesis, so the genesis cache is keyed by RPC
  URL and a fresh genesis check is required before the reconcile journals a
  channel as closed. A lying https endpoint remains ADR 0011's residual risk.

## Consequences

- A warm paid request on an open channel makes 0 chain reads before its answer
  and at most 1 after it. Under ADR 0022 the lab test
  `tests/lab/paid-warm-rpc-budget.test.ts` asserted at most 12 reads per warm
  ask. It now asserts 0 before the seller's engine dispatch and at most 1 after,
  so any new read before the answer fails it.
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

- The founder approved the buyer background interval (15 s), the buyer stale
  bound (60 s) and the seller stale bound (300 s) on 2026-12-20. The security
  review checked the seller bound against the grace period and the seller's
  settle latency.
- The exit paths are verified against the `@x402/svm` client only. Verifying the
  program-side handlers needs the program source or binary, which this
  repository does not have.
