# ADR 0030: Give buyer channel reconciliation one owner

- Status: Accepted
- Date: 2026-12-19
- Owners: Gyblos maintainers
- Amended by: [ADR 0050](0050-payment-in-doubt-blocks-one-seller.md), for what
  an uncertain payment blocks,
  [ADR 0085](0085-channel-close-from-account-state.md), for what proves a close
  and its amounts, and [ADR 0086](0086-release-openings-that-never-landed.md),
  for a seller opening that never landed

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
owners. The final channel account proves a close and its amounts. The pool
credits a matching journal generation only after the journal write.

Desktop status checks use the same job with a read-only chain policy. They can
record proven outcomes and credit refunds locally. The reader bounds RPC work,
and every write and renewal reads the account again.

## Consequences

The [job](../channel-reconcile.md) bounds work per pass and delays inconclusive
reads. A busy channel can wait for a later pass. A seller that has changed keys
cannot authorize a replacement for the old channel. Uncertain payments keep
their block. The seller's
[idle windows](0029-seller-unused-channel-idle-window.md) and the buyer's
existing withdrawal grace remain in force.
