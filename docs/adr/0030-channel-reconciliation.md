# ADR 0030: Give buyer channel reconciliation one owner

- Status: Accepted
- Date: 2026-12-19
- Owners: Gyblos maintainers
- Amended by: [ADR 0050](0050-payment-in-doubt-blocks-one-seller.md), for what
  an uncertain payment blocks, and [ADR 0066](0066-long-channel-history.md), for
  a history longer than one bounded read

## Context

A seller can close a prepared channel before its first request. The buyer then
has an opening marker and may have missed the refund. Independent startup,
expiry and idle-release checks could all skip that row. Expiry and a missing
seller are also consistent with a channel that still holds funds.

## Decision

One buyer job owns background channel reconciliation and uses finalized chain
history as evidence of a close or an absent opening.

The pure policy in core chooses an action. Node schedules and locks the work.
The payment adapter verifies evidence and writes through the existing journal
owners. A close must account for the deposit and exclude subsequent funding in
the same finalized history before the settlement becomes reusable. The pool
credits a matching journal generation only after the journal write.

Desktop status checks use the same job with a read-only chain policy. They can
record proven outcomes and credit refunds locally. The reader bounds RPC work
and reuses the verified original opening for historical charge reviews when it
still appears in a new finalized scan. Later funding can change the meaning of
an earlier close, so each write still requires fresh opening evidence and a
check of the remaining history. Renewals use the cached signature only to locate
the opening. A rejected checkpoint discards the old proof. Separate observations
share only a bounded set of verified signatures scoped to the endpoint, journal,
terms and original channel generation.

## Consequences

The [job](../channel-reconcile.md) bounds work per pass and delays inconclusive
reads. A busy channel can wait for a later pass. A seller that has changed keys
cannot authorize a replacement for the old channel. Uncertain payments keep
their block. The seller's
[idle windows](0029-seller-unused-channel-idle-window.md) and the buyer's
existing withdrawal grace remain in force.
