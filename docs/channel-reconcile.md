# Buyer channel reconciliation

The buyer can miss a seller close while it is stopped or while a prepared
channel waits for its first request.
[ADR 0030](adr/0030-channel-reconciliation.md) gives one job ownership of
background reconciliation. It can record an outcome without a new quote, without
sending a question and without opening a channel.

## Triggers and budget

The buyer starts a background pass when its credential gate is bound. That pass
has a five-second deadline. A timer requests a pass every 60 seconds while the
pool is running. An open channel last used before the buyer started is observed
once as soon as it has been unused for a minute, one channel per pass and one
pass per second, so a close that the buyer missed is recorded soon after it
starts. When the seller's settlement is on chain but not final, the next pass
runs after `settledRecheckSeconds`. Before freeing idle deposits for another
seller, the buyer also requests a five-second pass for pending openings and
uncredited refunds, excluding the selected seller. The deadline includes the
initial catalog read and the key ledger checks. After a release it rechecks
spendable funds, deducting other sellers' reservations. The usual balance,
channel count, consent and deposit checks still apply.

The seller picker uses `reconcileNow(seller, signal)` before reading
eligibility. The desktop budget check uses the same job across the pool. These
explicit checks get five seconds and bypass the timer's backoff without changing
its rotation. They observe even a recently used open channel, probe an opening
or credit a verified refund. They never initiate a withdrawal or resume one in
progress. The buyer reads the journal again after a check. A finalized close
takes precedence over local expiry. An open channel past expiry remains
unavailable. Missing evidence leaves the status unknown. In an uncapped pool,
observing a used channel close cannot by itself authorize another deposit.
Desktop Auto checks eligible sellers one at a time to avoid competing for the
manual turn. With uncapped Continue, the picker can show a returnable seller
after verified settlement. Sending still requires replacement authority and
obeys the configured renewal limits.

A manual check waits its turn, behind a background pass or another manual check,
within its original deadline. If the wait times out, the job returns `BUSY`.
Caller cancellation stops the wait. The budget check rereads the catalog within
the same deadline. A pending bill or an uncertain request still fails the budget
check, even on a settled legacy channel. This read cannot recover an approval,
sign a voucher or send a transaction.

Each pass takes up to four seller slots, rotating the starting position. A busy
or ineligible row takes no slot. A failed action or inconclusive observation
waits two, four, then at most eight timer intervals between attempts. A new
channel or a different action gets its own attempt. An observation before expiry
cannot defer the first expiry check. The retry schedule is in memory. A
successful withdrawal step waiting for the seller's grace remains eligible on
the next pass.

The job takes the existing per-seller lock, rereads the row and verifies the
channel and action before acting. It skips live leases, preparations and other
maintenance, checks the key ledger before each row, and stops on shutdown.
Cancellation stops waits for admission, pool access and recovery RPCs. A credit
or release checks the deadline again after reading the child journal, after
verifying the lock and before publishing the catalog. A cancelled wait leaves
the request, uncertainty flag and in-memory budget unchanged. Once publication
starts, the seller turn lasts until the write resolves or rejects.

Recovery checks the deadline after recording `CLOSING` and before dispatch. Once
dispatch starts, it holds the journal lock until the HTTP request resolves or
rejects, even if the provider ignores cancellation. An ambiguous first status
leaves the signed attempt pending. Credit uses the expected channel and request
identifiers. A refused credit leaves the journal proof in place. The outstanding
amount comes from the verified settlement refund, even when the buyer authorized
the full deposit.

## Decision table

`packages/core/src/channel-reconcile-policy.ts` chooses one action from the pool
row, the evidence already stored in the journal and the supplied time. The first
matching condition wins.

| Condition                                                                                                             | Action                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Seller check for an opening with a pending intent and a verified full return                                          | Retry only the local release under the seller lock. A live request, partial refund or unverified settlement still blocks it.                                                                                                                                                                                                                                                                                                                                                                    |
| Seller check for an abandoned opening with an outstanding intent and no charge or recoverable bill                    | Under the seller lock, prove absence, prove that the deposit landed, or retry release of an opening already proved absent. A proven absence frees the row. A landed deposit frees it only when the abandoned request was never written to the channel journal. A live request keeps the lock.                                                                                                                                                                                                   |
| Ready legacy opening sent, uncertain, OPENING or OPEN, no request, charge, reservation or pending delivery            | Only check for a missing deposit or a full refund. No withdrawal or idle release while uncertain.                                                                                                                                                                                                                                                                                                                                                                                               |
| Billing, one signed non-block bill awaiting confirmation for this request                                             | Observe under the seller lock. Credit only a verified close. Retry interrupted local credit.                                                                                                                                                                                                                                                                                                                                                                                                    |
| Background, ready channel ten minutes past expiry, no live lease, sole pending request matches uncertainty            | Resume withdrawal on OPEN or CLOSING. Retry local credit on a proved settlement. Otherwise hold.                                                                                                                                                                                                                                                                                                                                                                                                |
| Uncertain request not pending in its journal: opening never sent, or open channel uncharged or with question mark set | Release the request under the seller lock. The pool frees it only when the journal holds no request at all, or while the mark that a question sets before contacting the seller is still there; a declined request is removed from the journal. An opening that was prepared or signed, but not yet stored as ready to send, was never sent. A question that arrives meanwhile waits for the release. A live request keeps the lock, and a channel with a request in its journal stays blocked. |
| Missing or unready row, request, uncertainty, pending delivery, reserved amount or missing channel identifier         | Hold when no row above applies. No automatic withdrawal or release.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Opening proved absent                                                                                                 | Hold. No deposit was made.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Closed with a stored settlement and an outstanding refund                                                             | Credit the pool once, including a returned prepared opening.                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Other closed row                                                                                                      | Hold.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Close already requested, even with a sent opening marker                                                              | Continue the existing withdrawal, respecting the seller's grace.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Sent opening with no request                                                                                          | Check the original opening for absence, a landed deposit or a full refund, even after expiry. A landed deposit is recorded and the channel becomes usable. An unresolved opening stays protected from idle close.                                                                                                                                                                                                                                                                               |
| Open at least ten minutes past expiry                                                                                 | Observe settlement first. If still unsettled, run the existing withdrawal step.                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Open and expired or idle for at least ten minutes                                                                     | Observe a seller settlement. A local clock alone cannot prove one.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Other row                                                                                                             | Hold.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

A seller that changes keys or disappears supplies no evidence about the old
channel. Its original terms and deadlines remain binding. An uncertain payment
blocks new spending with its seller even after expiry; other sellers are not
affected ([ADR 0050](adr/0050-payment-in-doubt-blocks-one-seller.md)). The
background exception above uses the buyer's SOL for network fees and respects
the seller's grace period. It skips seller reconnection and waits for finalized
settlement evidence. See [ADR 0031](adr/0031-expired-interrupted-requests.md).

## Evidence and writes

`channel-reconcile-evidence-reader.ts` bounds each finalized observation to 32
logical RPC calls, including genesis, pagination and transaction reads. Each
observation has the RPC timeout and inherits the caller's deadline. Opening
failure and absence share a budget. A settlement and the transactions read for
it also share a budget. Transport retries remain independently limited.

The final channel account decides whether a channel is closed and for how much
([ADR 0085](adr/0085-channel-close-from-account-state.md)):

| Finalized account          | Closed | Charge                                          | Refund                                     |
| -------------------------- | ------ | ----------------------------------------------- | ------------------------------------------ |
| Holds funds                | No     |                                                 |                                            |
| Distributed                | Yes    | The total it settled                            | Its deposit, recharges included, less that |
| Gone, distribution found   | Yes    | What the program's transfers in it support      | What the payer received in it              |
| Gone, no distribution left | Yes    | Buyer and keys: everything signed. Seller: zero | Unknown                                    |

On a distributed account the buyer records that refund only after it read the
transaction that paid it. It looks for about twenty seconds, whatever other
transactions name the channel, and then records the charge with an unknown
refund. Only a check whose reads were all answered can end that wait: while
reads fail it lasts about ten minutes, as when the account is gone.

Tokens sent to the channel and other transactions that name it change none of
this. The program deletes the account in the distribution itself once the
opening is about ten minutes old, so a missing account is normal. It counts only
when a finalized read at least as recent as the current finalized slot shows it,
the program can no longer keep the account, and the channel has an accepted
charge or a proven opening. A failed read or an older one proves nothing.

Each side looks first at the transactions it signed itself. If none is the
distribution, a check reads the channel's transactions from the newest one back,
up to its budget, and saves how far it got. The next check continues there. The
last row applies only when everything listed was read, or a check could read
nothing more, and that lasted about ten minutes. A read that shows the account
with funds again starts the search and that time from zero. A buyer that
recovers a channel repeats the check while it advances.

A renewal reads the account again before it rotates the channel. The
[open-status reuse window](adr/0040-warm-paid-requests-without-chain-reads.md)
applies only to eligibility reads.

Absence follows the [opening recovery rules](recovery.md). For a returned
opening the journal must contain no requests, the charge must be zero and the
refund must be known and cover the whole initial deposit
([ADR 0065](adr/0065-recharge-an-open-channel.md)). A history that shows another
opening of the channel prevents it. If the journal recorded the return before
release failed, a seller check can finish that release after restart. It matches
the stored channel and request without another RPC read or a second credit.

The seller close, buyer reconciliation and recovery writers share
`acceptClosedSettlement`. It verifies the channel and the amount. Injected
observers must return the original frozen result of
`batchSessionObserver.settlement`. Its in-memory proof binds the opening and
terms to that exact result. A copy lacks this proof.

A transaction read as evidence must list the channel as a static or loaded
account and have the requested signature first. A missing or invalid status, or
a receipt that contradicts the finalized history, is not evidence. For
successful and failed openings, the decoded transaction must also match the
saved opening message, including when a saved scan position is checked again.

Request and key charge reviews use the same reading and cannot authorize a
close.

The buyer and recovery reject any charge above the approved total. A seller
whose account settled more records what was settled and its refund.

A sealed channel, or a closing one past its grace period, takes no more
vouchers. The seller then sends the distribution itself, after the seal when
nobody sealed. While a channel is closing it tries its voucher first, whatever
its own clock says, because only the program knows when the period ends. If the
buyer has no usable token account, the program keeps the refund. The buyer
records it as lost when the closing transaction proves that nothing reached it
and that it had no token account, and as unknown otherwise. The seller records
it as unknown. A buyer that returns to a channel recreates a missing account
with its own SOL when it can. Failures use the
[diagnostic envelope](diagnostics.md) without identifiers, signatures, balances
or raw errors.

After the full return is credited, the next authorized question can open a new
channel under the buyer's automatic policy. The job never retries a payment. See
[payment sessions](payment-sessions.md) for limits and close behavior.
