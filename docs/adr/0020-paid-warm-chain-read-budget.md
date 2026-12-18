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
second, measured from the moment that read started. Only an `OPEN` result is
stored. Every other result (closed, advanced, or any failure) is read again at
once, and nothing is reused across processes.

- The window is `BUYER_CHANNEL_OBSERVATION.openReuseMs` (1000 ms), keyed by RPC
  URL, state path, channel and terms. It is measured with `Date.now`: a
  backwards clock step disables reuse until the next read, and a forward step
  ends the window early.
- A reuse still checks the network: it runs the same genesis check as a read
  (`verifyPaymentNetwork`), and skips only the epoch read, the account read and
  the status computation. A reuse that fails the network check throws, as a read
  does.
- The settlement reconcile and the opening re-proof run on every call,
  unchanged. Caching the genesis check per observer or the opening proof was
  rejected: the native tests require a changed genesis, and a hidden opening
  transaction, to be refused on the next read.

The seller's voucher verifications are unchanged; they belong to the seller's
pre-service check.

## Consequences

- A warm paid request on an open channel makes 12 chain reads (from 14): buyer 8
  (three genesis checks, two epoch reads, one account read, one signature
  listing, one transaction read for the opening re-proof) plus the seller's 4.
  `tests/lab/paid-warm-rpc-budget.test.ts` asserts the total and the three
  genesis checks per request, so a new read on the warm path, or a dropped
  genesis check, fails the test.
- A seller close or settlement can be seen up to one second later than a fresh
  read would show it, plus the read's own latency.
- In a switch to another seller, a stale OPEN read within that second can make a
  just-closed channel look open: the switch then reports no switching channel or
  replacement required, where a fresh read would report closed.
- Not changed: the seller's 4 voucher reads per request.
