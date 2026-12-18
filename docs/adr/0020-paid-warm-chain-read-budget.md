# ADR 0020: Bound the chain reads of a warm paid request

- Status: Accepted
- Date: 2026-12-18
- Owners: Gyblos maintainers

## Context

After a paid channel is open, every paid request on it made 14 chain reads
(measured with the CLI end-to-end host: three genesis checks, three epoch reads,
six account reads, one signature listing and one transaction read). Ten of them
came from the buyer's channel observer: two status reads per request, one per
selection, and one settlement reconcile per request. Four came from the seller's
voucher verifications.

The observer reads at finalized commitment, so a seller's settlement or close is
reported only after finality. The public RPC rate-limits by IP, and the desktop
balance reads share that RPC.

## Decision

Within one process, the buyer reuses an open-channel status read for at most one
second from the start of that read. The window is
`BUYER_CHANNEL_OBSERVATION.openReuseMs` (1000 ms). A reuse is allowed only when
both a monotonic clock (`performance.now`) and the wall clock (`Date.now`) are
inside the window: the monotonic clock stops during system sleep, and the wall
clock catches that; a backwards wall-clock step fails the check and disables
reuse until the next read.

- A status read is keyed by RPC URL, state path, channel and terms. It takes a
  token when it starts, which clears any entry for its key, so nothing is reused
  while it runs. It settles with that token. Only the newest read started for a
  key can settle it, so an older read finishing later cannot overwrite a newer
  outcome.
- Only an `OPEN` outcome is kept. A `CLOSED`, `ADVANCED` or failed status read
  clears the entry, and the next call reads the chain again.
- A reuse does not read the chain for the status. It runs the genesis check
  (`verifyPaymentNetwork`) and the same journal check the status read runs
  before any chain read (`verifiedOpeningRecord`, in `batch-session-reuse.ts`):
  the opening record must exist with the same terms, and the channel must match.
  If either check fails, the reuse is abandoned and a full status read runs,
  which clears the entry and reports the failure as it always has.
- A reuse skips the chain reads of the status read: the tip read, the checkpoint
  and history scan, the channel account read and the opening proof, and the
  status decision. It does not read the caller's abort signal; the caller's
  timeout bounds it. The settlement reconcile and the opening re-proof run on
  every call, unchanged.

Caching the genesis check per observer, or the opening proof, was rejected: the
native tests require a changed genesis, and a hidden opening transaction, to be
refused on the next read.

The seller's voucher verifications are unchanged; they belong to the seller's
pre-service check.

## Consequences

- A warm paid request on an open channel makes 12 chain reads (from 14). The lab
  test `tests/lab/paid-warm-rpc-budget.test.ts` asserts the total and the three
  genesis checks per request, so a new read on the warm path, or a dropped
  genesis check, fails the test. The split by role (buyer 8, seller 4) follows
  from the code path; the test counts per method across both roles.
- A seller's settlement or close can be seen up to one second later than a fresh
  read would show it, plus the read's own latency.
- A close that completes inside the window can read as `OPEN` until the entry
  expires, one second after its read began. The buyer's eligibility path checks
  the journal before it observes, so a close the buyer has journaled as closed
  is not masked. The memo has no invalidation hook: closes run in the node
  package and in the payments package, and the node package cannot reach the
  buyer memo. Invalidating it through a port is a follow-up.
- In a switch to another seller, a read that is stale by up to one second can
  change the blocker a switch reports (replacement required, or none when
  authorized) compared with a fresh read (closed, or none for an advanced
  channel).
- Not changed: the seller's 4 voucher reads per request.
