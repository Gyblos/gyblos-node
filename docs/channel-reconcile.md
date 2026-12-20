# Buyer channel reconciliation

The buyer can miss a seller close while it is stopped or while a prepared
channel waits for its first request.
[ADR 0030](adr/0030-channel-reconciliation.md) gives one job ownership of
background reconciliation. It can record an outcome without a new quote, without
sending a question and without opening a channel.

## Triggers and budget

The buyer starts a background pass when its credential gate is bound. That pass
has a five-second deadline. A timer requests a pass every 60 seconds while the
pool is running. Before freeing idle deposits for another seller, the buyer also
requests a five-second pass for pending openings and uncredited refunds,
excluding the selected seller. The deadline includes the initial catalog read
and the key ledger checks. After a release it rechecks spendable funds,
deducting other sellers' reservations. The usual balance, channel count, consent
and deposit checks still apply.

Only one pass runs at a time. Each pass takes up to four seller slots, rotating
the starting position. A busy or ineligible row takes no slot. A failed action
or inconclusive observation waits two, four, then at most eight timer intervals
between attempts. A new channel or a different action gets its own attempt. An
observation before expiry cannot defer the first expiry check. The retry
schedule is in memory. A successful withdrawal step waiting for the seller's
grace remains eligible on the next pass.

The job takes the existing per-seller lock, rereads the row and verifies the
channel and action before acting. It skips live leases, preparations and other
maintenance, checks the key ledger before each row, and stops on shutdown.
Cancellation stops waits for the catalog and recovery RPCs. A late catalog
response cannot start a credit or release. Recovery checks the deadline after
recording `CLOSING` and before dispatch. Once dispatch starts, it holds the
journal lock until the HTTP request resolves or rejects, even if the provider
ignores cancellation. An ambiguous first status leaves the signed attempt
pending. Credit uses the expected channel and request identifiers. A refused
credit leaves the journal proof in place. The outstanding amount comes from the
verified settlement refund, even when the buyer authorized the full deposit.

## Decision table

`packages/core/src/channel-reconcile-policy.ts` chooses one action from the pool
row, the evidence already stored in the journal and the supplied time. The first
matching condition wins.

| Condition                                                                                                     | Action                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Ready legacy opening sent, uncertain, OPENING or OPEN, no request, charge, reservation or pending delivery    | Only check for a missing deposit or a full refund. No withdrawal or idle release while uncertain.                                  |
| Missing or unready row, request, uncertainty, pending delivery, reserved amount or missing channel identifier | Hold. No automatic withdrawal or release.                                                                                          |
| Opening proved absent                                                                                         | Hold. No deposit was made.                                                                                                         |
| Closed with a stored settlement and an outstanding refund                                                     | Credit the pool once, including a returned prepared opening.                                                                       |
| Other closed row                                                                                              | Hold.                                                                                                                              |
| Close already requested, even with a sent opening marker                                                      | Continue the existing withdrawal, respecting the seller's grace.                                                                   |
| Sent opening with no request                                                                                  | Check the original opening for absence or a full refund, even after expiry. An unresolved opening stays protected from idle close. |
| Open at least ten minutes past expiry                                                                         | Observe settlement first. If still unsettled, run the existing withdrawal step.                                                    |
| Open and expired or idle for at least ten minutes                                                             | Observe a seller settlement. A local clock alone cannot prove one.                                                                 |
| Other row                                                                                                     | Hold.                                                                                                                              |

A seller that changes keys or disappears supplies no evidence about the old
channel. Its original terms and deadlines remain binding. An uncertain payment
stays blocked, including after expiry.

## Evidence and writes

Absence follows the [opening recovery rules](recovery.md). For a returned
opening the journal must contain no requests, the charge must be zero and the
refund must equal the entire deposit. A stored close can be reused. Otherwise
the adapter checks the original opening and distribution against finalized
history, including the fee split. A later increase in escrow or an unreadable
later receipt prevents acceptance.

The seller close, buyer reconciliation and recovery writers share
`acceptClosedSettlement`. It verifies the channel, transaction, amount and
deposit total, and checks later transactions from the same finalized scan before
writing. Injected observers must return the original frozen result of
`batchSessionObserver.settlement`. Its in-memory proof binds the opening and
terms to that exact result. A copy lacks this proof. Successful transactions
that reference the channel must have both token balance arrays. Empty arrays are
valid. Each balance must identify its owner and mint, including balances at an
index seen before the transaction. Owner and mint must be canonical Solana
addresses. A missing or invalid transaction status or a receipt that contradicts
the finalized signature history prevents verification. Each successful receipt
in that history must list the channel as a static or loaded account. Each
receipt must have the requested transaction signature first. For successful and
failed openings, the decoded transaction must also match the saved opening
message, including when revalidating a scan checkpoint. A valid failed
transaction with a matching failure in history contributes no balance change.

Request and key charge review use `historicalSettlement`, which stops at the
verified distribution and cannot authorize a close. Writers check subsequent
receipts in the same scan, within the observation deadline.

The seller requires its frozen charge exactly. The buyer and recovery reject any
charge above the approved total. A historical read alone does not authorize a
write. Failures use the [diagnostic envelope](diagnostics.md) without
identifiers, signatures, balances or raw errors.

After the full return is credited, the next authorized question can open a new
channel under the buyer's automatic policy. The job never retries a payment. See
[payment sessions](payment-sessions.md) for limits and close behavior.
