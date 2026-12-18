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
two voucher verifications.

Each buyer read is a finalized read, so the observer already reports a seller's
settlement or close only after finality, about thirteen seconds behind the chain
tip. The public RPC rate-limits by IP, and the desktop balance reads share that
RPC.

## Decision

The buyer reuses one open-channel status read for at most one second within a
process. Only an `OPEN` result is reused. Every other result (closed, advanced,
or any failure) is read again at once, and no result is reused across processes.

- The reuse window is `BUYER_CHANNEL_OBSERVATION.openReuseMs` (1000 ms). It is
  measured on the monotonic clock, so a wall-clock change cannot extend it.
- A reuse skips the observer for that channel and terms only. Uncertain results
  still block: a read that throws is not stored.
- Every other buyer read keeps its check: the network (genesis) check runs on
  each observation, and the settlement reconcile still re-proves the original
  opening transaction on each call. Removing either would let a later failing
  check pass, which the native tests for a changed genesis and for a hidden
  opening transaction reject.

The seller's voucher verifications are unchanged; they belong to the seller's
pre-service check.

## Consequences

- A warm paid request on an open channel makes 11 chain reads (from 14): buyer 7
  (two genesis checks, two epoch reads, one account read, one opening re-proof,
  one signature listing) plus the seller's 4. A back-to-back burst of requests
  reuses the status read, so its buyer cost is lower.
- A seller close or settlement can be seen up to one second later than before.
  That is below the finality lag the observer already accepts, and a request
  that races a close is refused by the seller, as any read-then-send race is.
- The bound is a test budget (`tests/lab/paid-warm-rpc-budget.test.ts`), so a
  new read on the warm path fails CI.
- Not done: caching genesis per process and caching the opening re-proof were
  rejected because the native tests require them to be re-checked per read.
  Reducing the seller's voucher reads is a separate change to seller code.
