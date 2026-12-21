# ADR 0022: Bound the chain reads of a warm paid request

- Status: Superseded by [ADR 0038][adr-0038]
- Date: 2026-12-18
- Owners: Gyblos maintainers

## Context

After a paid channel is open, every paid request on it made 14 chain reads
before this change, at its branch point `e9ff7afb1`. The lab budget test
`tests/lab/paid-warm-rpc-budget.test.ts` is added by this change; the baseline
was measured by running that test against the branch point. The 14 reads were
three genesis checks, three epoch reads, six account reads, one signature
listing and one transaction read. By the code path, ten of them came from the
buyer's channel observer (two status reads per request, one per selection, and
one settlement reconcile per request) and four from the seller's voucher
verifications. The test counts per method, not per role, so this split is
inferred.

The observer reads at finalized commitment, so a seller's settlement or close is
reported only after finality. Each chain read is an RPC request. The public RPC
limits requests per IP and answers HTTP 429; `rpc-rate-limit.ts` retries a 429
within a bounded wait.

## Decision

Within one process, the buyer reuses an open-channel status read for at most one
second from the start of that read. The window is
`BUYER_CHANNEL_OBSERVATION.openReuseMs` (1000 ms). A reuse is allowed only when
both a monotonic clock (`performance.now`) and the wall clock (`Date.now`) are
inside the window. On some platforms the monotonic clock stops during system
sleep, and the wall clock catches that; a backwards wall-clock step fails the
check and disables reuse until the next read.

- A status read is keyed by RPC URL, state path, channel and terms. Starting a
  read clears the entry for its key, so nothing is reused while it runs. Only
  the newest read started for a key can store an `OPEN` outcome. A read that
  finishes as `CLOSED` or `ADVANCED` clears the entry for its key, whichever
  read started last, because a channel that closed stays closed. A read that
  fails stores nothing.
- A reuse does not read the chain for the status. It runs the genesis check
  (`verifyPaymentNetwork`) and the journal check the status read runs before any
  chain read (`verifiedOpeningRecord`, in
  `channel-reconcile-evidence-reuse.ts`): the opening record must exist with the
  same terms, and the channel must match. The journal state must be `open`; any
  other state (opening, closing, closed) is not reused. A settlement this
  observer has already proven is reported as `CLOSED`, and that reuse leaves the
  entry as it is.
- If a reuse fails for any reason (a failed check, a transient RPC error), or
  its result arrives after the window has passed, the observer runs a full
  status read. That read clears the entry and reports failures as it always has.
- A reuse skips the chain reads of the status read: the tip read, the checkpoint
  and history scan, the channel account read and the opening proof, and the
  status decision. It does not read the caller's abort signal. Its genesis check
  is bounded by the RPC timeout (`TIMEOUTS.rpc`), and the caller stops waiting
  when its own signal ends. The settlement reconcile and the opening re-proof
  run on every call, unchanged.

Caching the genesis check per observer, or the opening proof, was rejected: the
native tests require a changed genesis, and a hidden opening transaction, to be
refused on the next read.

The seller's voucher verifications are unchanged; they belong to the seller's
pre-service check.

## Consequences

- A warm paid request on an open channel makes 12 chain reads (from 14). The lab
  test `tests/lab/paid-warm-rpc-budget.test.ts` asserts the total and the three
  genesis checks per request, so a new read on the warm path, or a dropped
  genesis check, fails the test. The split by role (buyer 8, seller 4) is
  inferred from the code path; the test counts per method across both roles.
- A seller's settlement or close can be seen up to one second later than a fresh
  read would show it.
- A close on chain that the journal does not yet record, such as the seller's,
  can read as `OPEN` until the entry expires, one second after its read began.
  The same holds for an advance by the seller: a stale `OPEN` can hide an
  `ADVANCED` read inside the window. A close the journal records (`closing` or
  `closed`) is not masked, because a reuse needs the journal to read `open`. The
  memo has no invalidation hook: closes run in the node package and in the
  payments package, and the node package cannot import the buyer package.
  Clearing the memo from those paths needs a port from buyer; that is a
  follow-up.
- In a switch to another seller, a stale `OPEN` inside the window can make the
  switch report `REPLACEMENT_REQUIRED`, or no blocker when the replacement is
  authorized, where a fresh read would see the old channel closed and take the
  closed-channel path. A reused read never reports a close that has not
  happened: it returns `OPEN` from an earlier open read, or `CLOSED` only for a
  settlement the observer has proven.
- Not changed: the seller's 4 voucher reads per request.

[adr-0038]: 0038-warm-paid-requests-without-chain-reads.md
