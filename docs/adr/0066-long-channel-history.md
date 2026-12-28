# ADR 0066: Use the channel account when its history is too long

- Status: Superseded by [ADR 0085](0085-channel-close-from-account-state.md)
- Date: 2026-12-25
- Owners: Gyblos maintainers
- Amends: [ADR 0030](0030-channel-reconciliation.md), for a history longer than
  one bounded read

## Context

[ADR 0030](0030-channel-reconciliation.md) proves a close from the finalized
history of a channel, and one read of that history is bounded in calls and time.
A channel whose history is longer than one read could neither prove a close nor
prove that there was none. Repeating the read started from the same point and
ended the same way.

## Decision

When a read of the history reaches its bound, and only then, the finalized
channel account decides:

- An account that is not distributed has no finished close, so the seller sends
  its close and the buyer its withdrawal. The program pays the seller only what
  its last voucher adds to earlier payouts, so an earlier payout changes
  nothing.
- A distributed account proves a close when the total it paid equals the charge
  of one receipt, and that charge plus its refund covers the whole deposit of
  the account, later recharges included. That receipt comes from the history or
  from a transaction the journal names: the recorded settlement, the buyer's
  withdrawal or a transaction the seller sent. It must still match the terms and
  the shares.
- The account stands for the opening transaction, because it is matched on both
  parties, mint, salt, opening slot, delay and distribution.
- In any other case the first error stands and nothing is written.

The receipts already examined are kept, so the next read starts after them. A
payout that is not a close is never skipped.

A failed read or an ambiguous receipt is not a long history and never reaches
this path. The status check of a channel (`chainStatus`), which the seller uses
for its channel and the buyer for a recharge, uses the account alone.

## Consequences

An observation makes at most a second bounded read. Sending a close and
withdrawing a deposit no longer depend on the length of the history.

Recording a close that is already on chain still can. No money moves in these
cases, and the journal stays unfinished:

- A side that did not send the close has no transaction to name, so its scan has
  to reach the close. This covers a buyer that missed the seller's close, a
  seller that missed the buyer's withdrawal, and the buyer's status check before
  a new request. The scan advances one read at a time, but not when about 320
  new transactions fill one listing, nor when about 28 come before the opening.
- After an earlier payout no single receipt equals the total, so the close is
  refused, as it was before this record.
- A renewal needs the account when the history is too long, and the seller can
  already have reclaimed its rent.

Reading the listing in parts would remove the first case.
