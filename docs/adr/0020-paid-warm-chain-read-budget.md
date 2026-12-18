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
second, measured on a monotonic clock (`performance.now`) from the moment that
read started.

- A status read is keyed by RPC URL, state path, channel and terms. When a read
  starts, the entry for its key is replaced by an unsettled entry, so nothing is
  reused while it runs. A read settles with its own token. Only the newest read
  started for a key can settle it, so an older read finishing later cannot
  overwrite a newer outcome.
- Only an `OPEN` outcome is kept. A `CLOSED`, `ADVANCED` or failed read clears
  the entry, and the next call reads the chain again.
- A reuse does not read the chain for the status. It runs the same genesis check
  as a read (`verifyPaymentNetwork`), then the same local checks `context()`
  runs before any chain read: the journal record must exist and carry the same
  terms and channel, and a settlement this observer has already proven is
  reported as `CLOSED`. A failed check throws, as a read does.
- What a reuse skips: the tip read, the checkpoint and history scan, the channel
  account read, the opening proof and the status decision. The settlement
  reconcile and the opening re-proof run on every call, unchanged.

Caching the genesis check per observer, or the opening proof, was rejected: the
native tests require a changed genesis, and a hidden opening transaction, to be
refused on the next read.

The seller's voucher verifications are unchanged; they belong to the seller's
pre-service check.

## Consequences

- A warm paid request on an open channel makes 12 chain reads (from 14): buyer 8
  (three genesis checks, two epoch reads, one account read, one signature
  listing, one transaction read for the opening re-proof) plus the seller's 4.
  `tests/lab/paid-warm-rpc-budget.test.ts` asserts the total and the three
  genesis checks per request, so a new read on the warm path, or a dropped
  genesis check, fails the test.
- A seller's settlement or close can be seen up to one second later than a fresh
  read would show it, plus the read's own latency.
- A close that this process completes can still read as `OPEN` for up to one
  second after it completes, if a status read ran while the close was in
  progress. The memo is not invalidated by `closing()`, because that method runs
  in the payments package, which the buyer memo does not reach. A status read
  made after the close finishes within that second is the exposure.
- In a switch to another seller, a stale `OPEN` read within the window can
  report no switching channel or replacement required, where a fresh read would
  report closed.
- Not changed: the seller's 4 voucher reads per request.
