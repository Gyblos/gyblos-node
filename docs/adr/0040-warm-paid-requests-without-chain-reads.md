# ADR 0040: Keep chain reads off the warm paid request path

- Status: Accepted
- Date: 2026-12-20, amended 2026-12-21
- Owners: Gyblos maintainers
- Supersedes: [ADR 0022](0022-paid-warm-chain-read-budget.md)
- Amended by: [ADR 0043](0043-seller-opening-verified-once.md), for the seller's
  opening verification and deposit settle;
  [ADR 0050](0050-payment-in-doubt-blocks-one-seller.md), for what an uncertain
  payment blocks.
- Scope: the payment layer only. Control connection reuse, quote reuse and
  background catalog refresh are selection-layer work in #1415 and are not
  decided here.

## Context

A paid request on an open channel makes chain reads before its answer. ADR 0022
bounded them to 12 per request (buyer 8, seller 4, inferred from the code path).
The lab latency baseline of [request timing](../request-timing.md) counted 18
chain reads per warm request before this decision, 14 of them on the buyer. The
buyer's reuse window (1 s) expires between two asks a human makes, so the reuse
does not cover real use.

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

- A warm paid request makes no chain read before dispatch while its reuse window
  is fresh. The decision uses the local journal, written by a single writer
  under the runtime lock, and the latest accepted voucher. The reused status
  reads no genesis hash: the window is keyed by RPC URL, journal path, terms and
  channel, and only a full status read or the proof of the opening, which both
  check the genesis hash, opens it.
- A full status read that finds the channel open opens the window for
  `BUYER_CHANNEL_OBSERVATION.staleMs` (60 s). A reuse that finds the window
  older than `BUYER_CHANNEL_OBSERVATION.backgroundMs` (15 s, the seller's poll
  interval) starts one background status read and does not wait for it. A
  background read that fails or finds the channel not open closes the window;
  one that finds it open restarts the window from the time the read started.
- A proven opening opens the window too, when the question itself opened the
  channel. Before the buyer uses a new channel it waits until the opening is
  proven at finalized commitment: that check reads the genesis hash, the tip,
  the account and the opening transaction, and compares the account with the
  signed terms. The window starts when the check that answered `PRESENT`
  started, not when the wait began. It opens only while the buyer has signed no
  charge on the channel, because the check does not compare the settled amount
  and a settle needs a signed voucher. Any other answer opens nothing. A channel
  opened ahead ([ADR 0017](0017-prepare-paid-channel-on-selection.md)) gains
  less: its first question still reads the chain, because it proves the pending
  opening again.
- After each paid answer the buyer keeps a fresh window fresh in the background.
  It reads the channel account once, `BUYER_CHANNEL_OBSERVATION.refreshMs` (40
  s) after the start of the last read that started or extended the window, and
  stops `BUYER_CHANNEL_OBSERVATION.idleMs` (8 minutes) after the last paid
  answer. The seller closes a channel after 10 idle minutes
  (`BATCH_SESSION_DEFAULTS.idleMs`), so the window, which can outlive the last
  refresh by 60 s, normally ends about a minute before that (slow reads after
  the answer use up part of it): a question that returns later checks the
  channel first instead of going to one that is closing. 40 s is the 60 s bound
  less the 20 s RPC timeout, so a read that uses its whole timeout still ends
  inside the window.
  - It extends the window only while it is still fresh. It never opens one.
  - It extends only if the response's context slot is higher than the slot of
    the last single read, and only as far as the slots allow: the new start is
    the earlier of the time the read started and the time of the last single
    read plus 440 ms per slot since then. A node that stopped, even just after a
    read, therefore cannot keep a window open past 60 s from the slot it stopped
    at, with the two limits given under the safety argument. 440 ms is Solana's
    400 ms target plus a tenth, so slots a little slow do not shorten the
    window.
  - A read that does not move the start far enough is repeated a quarter of
    `refreshMs` (10 s) later while the window is fresh, so one answer from a
    node that is behind does not end the refresh. Two refreshes of one channel
    are never closer than that; the read after an answer is separate.
  - An answer can outlast the window: a long one may end more than 40 s after
    the last read. The buyer then first runs one full status read in the
    background, which restarts the window, and continues with the single reads.
    It does this only for a window that no failure closed.
  - A read that fails, has no integer slot, or finds the channel not open,
    changed or with a settled amount, closes the window.
  - It does not count as a full read. The 15 s of the background status read run
    from the last full read, so a question after a pause still starts one.
  - It uses the configured RPC directly, never the Gyblos RPC proxy: nobody
    waits for it, and it spends none of the proxy's budget.
  - Closing the buyer stops it and cancels a read in flight, and the reads after
    an answer too.
  - A failure leaves no diagnostic, like the other background reads: the next
    question runs the full check and reports what it finds.
- While the window is fresh the pre-request settlement reconcile is skipped
  (`channelCurrent` in `packages/node/src/buyer-session.ts`).
- After the answer the buyer makes one account read of the channel. A channel
  that is no longer open, has a settled amount, or cannot be read closes the
  window, so the next request runs the full pre-request check, which proves any
  settle or close before it is journaled.
- A paid request that fails closes the window, so a channel the seller closed or
  refused is read in full before the next request. If the journal cannot be read
  to find which channel it was, every window closes.
- The background, refresh and post-answer reads run outside the request timer,
  so they are never counted as reads of the request.
- The buyer runs today's full pre-request check when:
  - the process has restarted (no window in memory);
  - the window was closed by a background, refresh or post-answer read, or by a
    failed request; or
  - the window is older than 60 s: after the idle stop, after the computer slept
    for longer than that, or when the RPC node stopped advancing.

### Seller

- A paid request makes no chain read before its answer. Voucher checks read the
  mint from a cache kept for the process and every other account they read from
  a cache kept per session, refreshed in the background after each successful
  closing read (the 15 s poll and the read before a close). An account that is
  missing on its first read is not cached; a refresh that fails or finds a
  cached account missing keeps the cached value. The cache therefore proves
  nothing about the channel being open: the rules below do. The settle and close
  use the live RPC.
- Expiry is checked on every request against the signed terms and the local
  clock.
- The closing read answers the channel's finalized status, and only an open
  channel keeps the seller working:
  - Open restarts the 300 s bound below, from the time the read started, but
    only if the RPC's finalized slot is higher than at every earlier restart. A
    node that stopped advancing, or a slower one behind the same URL, does not
    restart it.
  - Closing, sealed or distributed ends the session: the seller stops accepting
    work and tries to settle.
  - An account that is not found proves nothing. A node may not show a new
    channel yet, so the seller does not close the session, but the bound keeps
    running. A channel needs at least the grace period (900 s or more) to go
    from open to gone, so the bound has always run out before that.
- The seller stops accepting paid work when it has not seen the channel open for
  `BATCH_SESSION_DEFAULTS.chainStaleMs` (300 s). The bound starts when the
  session is created and restarts only as above. It is checked when each paid
  request is reserved, plain or block mode; a request admitted before the bound
  finishes its blocks, however long it takes. The refusal is `UNAVAILABLE`,
  reported with the diagnostic code `SELLER_CHAIN_STALE`.
- The buyer releases a refused request against the seller's snapshot proof
  (open, nothing reserved, cumulative unchanged), so it is never journaled as
  uncertain. The seller received the prompt, so the buyer reports a declined
  request that was sent: nothing is charged, and it is neither marked never sent
  nor retried automatically. The wire carries only `UNAVAILABLE`, so any
  `UNAVAILABLE` refusal with a matching snapshot proof is handled this way and
  reported as `REQUEST_DECLINED`, the code the buyer uses for a request the
  seller refused before charging.
- The closing read moves out of the reserve lock. Freezing the highest voucher
  and submitting the close stay serialized with reserve, and the seller's seal
  must land before `closureStartedAt + gracePeriod` by its local clock.

### Unchanged

- Uncertain payments block further calls to their seller until reconciled.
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
  still has about 600 s after it stops admitting requests to recover and settle,
  less what a request already in progress takes.
- Limits of the bound: a node that advances but is behind adds its delay to the
  300 s, so one more than 10 minutes behind can hide a whole grace period. A
  restart starts the bound and the slot rule over. The bound uses the seller
  computer's clock: setting it back during an outage extends the bound.
- Seller early settle (a modified seller): the buyer detects it in the account
  read after the answer, at the next background read, or during a pause at the
  next refresh, normally within about 40 s. The in-flight request is delivered
  and billed at its price, and no later request goes to that channel without a
  full status read. The buyer loses nothing beyond the delivered work it signed
  for: the rest is refunded by `distribute`, and vouchers signed after a seal
  cannot be settled. A missed post-answer read leaves the window open for at
  most 60 s, which costs availability and can leave the journal's spend figure
  too high, but it costs no funds. The retirement rules for such a seller are
  unchanged.
- Seller RPC outage longer than the grace period, or a seller computer that
  slept through it: the channel can be sealed, distributed or gone when the RPC
  answers again. The bound has run out, and none of those answers restarts it. A
  restarted seller has an empty account cache, so its voucher check reads the
  account itself and refuses.
  `tests/lab/seller-outage-past-grace-native.test.ts` covers each state, with a
  restart and with a failed account refresh.
- Seller RPC outage: after 300 s without a read that shows the channel open, the
  seller refuses new paid requests on it. A seller whose RPC is down cannot
  submit its own settle either, so the outage adds no new way to lose channel
  funds. The seller can still lose up to 300 s of work it served but could not
  settle.
- Buyer RPC outage: a failed background or post-answer read closes the window,
  and the buyer runs the full pre-request check, as today.
- A lagging RPC node: a refresh asks for no minimum slot, so a node that is
  behind but still advancing can hide a settle for as long as it is behind, as
  it can for the other reads. A node that stopped cannot extend the window past
  60 s from its last slot, because of the slot rule, with two limits. The first
  single read of a window is taken as current, so a node already behind at that
  read is trusted for as long as it was behind. And slots faster than 440 ms add
  the difference: with 200 ms slots, a node that stops halfway to a refresh
  gains about 20 s. The rule covers the single reads only: a full status read
  asks for no slot either, so a question asked while the node is stopped still
  restarts the window, as before this amendment. Either case can cost a refused
  or in-flight request, never funds, and the next question's background read
  checks again.
- A changed genesis hash: the RPC URL is fixed for the process and must be https
  or loopback (ADR 0021), and the window is keyed by it. The post-answer read
  and the refresh skip the genesis hash. The first can only close the window.
  The second can also extend one that a full read or a proven opening started,
  and it compares the account's payer, mint, salt, open slot, grace period and
  splits with the signed terms. Every read that journals a channel as closed or
  settled is a full read that checks it. A lying https endpoint remains ADR
  0011's residual risk.

## Consequences

- A warm paid request on an open channel makes 0 chain reads before its answer
  and at most 1 after it, on both sides. Under ADR 0022 the lab test
  `tests/lab/paid-warm-rpc-budget.test.ts` asserted at most 12 reads per warm
  ask. It now asserts that each warm ask waits on 0 chain reads (the reads made
  inside the buyer's request timer), so any new read on the request path fails
  it. The buyer's other reads, counted until they settle after each answer, stay
  within 1 per answer plus one background status read per 15 s; the run pauses
  15 s before its last ask so that read always happens and is checked. The first
  one after an opening costs 6 reads instead of 3: it scans the channel's
  transactions and proves the opening again for the observer that later reads
  reuse. Before the opening started the window, the second question waited for
  those 6 reads. Seller background polls are not counted there. The seller side
  is `tests/lab/seller-warm-reads-native.test.ts`: over the native program, a
  warm seller reserves, bills and accepts paid requests with 0 account reads and
  0 RPC calls, so removing its account cache fails it.
- A buyer process that serves one request, such as each `gyblos buyer chat`
  call, has no window and runs the full pre-request check. The CLI latency lab
  test records its warm budget at 7 chain reads inside the request and 8 for
  every process, with seller polls kept out of the measured chat.
- A seller's settle or close is seen after the answer, or up to one background
  interval (15 s) later than a fresh read would show it.
- `tests/lab/paid-window-reads.test.ts` runs the real CLI with the window
  shortened, with a shorter idle stop. The question after an opening and the one
  after a pause three times the window wait for 0 chain reads. The one after the
  idle stop, and the one after a pause on a node that stopped, run the full
  check.
- The background status read runs only when a paid request uses the channel. On
  a healthy node the refresh adds at most 90 single account reads per hour and
  channel while the buyer keeps asking, and at most 12 after the last answer;
  then an idle buyer makes none. A node that lags by most of the window can
  raise that to one read per 10 s. An answer that ends over 40 s after the last
  read adds one full status read. Someone who asks every 3 minutes makes about
  160 calls per hour, 80 of them refreshes. Sixteen channels in use at once, the
  maximum, make 4 calls per 10 s, against the public RPC's limit of 100 per IP.
- A seller whose RPC has not shown a channel open for more than 5 minutes,
  because it fails, stopped advancing or does not find it, stops serving paid
  work on that channel. This is a new refusal, reported with the diagnostic code
  `SELLER_CHAIN_STALE`. The buyer shows the refused request as declined, charges
  nothing and does not resend the prompt to another seller on its own.
- The chain-read budget numbers (0 before, at most 1 after) replace ADR 0022's
  12, its one-second reuse window and its genesis-per-request rule.

## Open points for review

- The founder approved the buyer background interval (15 s), the buyer stale
  bound (60 s) and the seller stale bound (300 s) on 2026-12-20. The security
  review checked the seller bound against the grace period and the seller's
  settle latency.
- The exit paths are verified against the `@x402/svm` client only. Verifying the
  program-side handlers needs the program source or binary, which this
  repository does not have.
