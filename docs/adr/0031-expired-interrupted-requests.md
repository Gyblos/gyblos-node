# ADR 0031: Recover expired channels with an interrupted request

- Status: Accepted
- Date: 2026-12-20
- Owners: Gyblos maintainers
- Amended by: [ADR 0050](0050-payment-in-doubt-blocks-one-seller.md), for what
  an uncertain payment blocks

## Context

A seller can disappear after a buyer signs a bill. A missing acknowledgment does
not prove that the seller abandoned its claim. Waiting for that seller forever
can strand the deposit and prevent further paid work.

## Decision

Let the background reconciler start withdrawal ten minutes after expiry for an
inactive channel with one matching interrupted request.

Use the existing expiry schedule and seller lock. Recheck the channel and
request against the journal under that lock. Skip active work, unresolved
openings and ambiguous records. Billing checks stay passive. The withdrawal path
checks for settlement first and uses the original channel and its persisted
transaction attempts. Never replay the question to force recovery.

## Consequences

The buyer can pay network fees in SOL without another click. The seller retains
the channel's full grace period to claim. A local deadline, a missing account or
a submitted transaction cannot unlock spending. Credit the verified refund once,
only after finalized evidence accounts for the deposit. Missing proof keeps the
block in place. A manual trigger would give the buyer control over fee timing
but leave unattended buyers blocked until someone intervenes.
