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
failure and absence share a budget. A settlement and all its later receipts also
share a budget. Transport retries remain independently limited. The scan of a
channel's history stops after 10 seconds, so half of the RPC timeout is left for
the account.

A scan too long to finish in this budget keeps the receipts it examined as a
checkpoint and reads the finalized channel account with a second budget of the
same size. The account can show that no close finished, or prove a close whose
charge equals the total the account paid and whose refund covers the rest of its
deposit ([ADR 0066](adr/0066-long-channel-history.md)). Otherwise the scan
cannot authorize a write, and a later observation starts from the checkpoint
when the opening was already found.

Each reader retains at most 16 verified opening signatures in memory. The cache
key binds the RPC endpoint, journal path, parties, terms, channel generation and
original opening. Request reviews share a reader in the process, API key reviews
within one buyer manager and renewals within one buyer pool or seller registry.
A new backend can look up the previous signature without retaining a signer,
credentials or an RPC client. Injected RPC clients have separate identities.
Each call gets its own deadline, read budget and observation state.

A historical charge review rechecks the network and journal and can reuse an
opening only when a new finalized scan lists its signature. A rejected
checkpoint invalidates the previous proof. A renewal may look up the original
signature first but must verify it again and rule out later funding before
rotating the channel. Settlement writes and checkpoint updates require opening
evidence from the current observation. A cached opening never replaces the
distribution or subsequent funding checks. The
[open-status reuse window](adr/0040-warm-paid-requests-without-chain-reads.md)
applies only to eligibility reads.

Absence follows the [opening recovery rules](recovery.md). For a returned
opening the journal must contain no requests, the charge must be zero and the
refund must cover the whole initial deposit
([ADR 0065](adr/0065-recharge-an-open-channel.md)). If the journal recorded the
return before release failed, a seller check can finish that release after
restart. It matches the stored channel and request without another RPC read or a
second credit. Otherwise the adapter checks the original opening and
distribution against finalized history, including the fee split. A later
increase in escrow or an unreadable later receipt prevents acceptance.

The seller close, buyer reconciliation and recovery writers share
`acceptClosedSettlement`. It verifies the channel, transaction, amount and
deposit total, and checks later transactions from the same finalized scan before
writing. When that scan is too long, the total paid by the distributed account
replaces the check of later transactions. Injected observers must return the
original frozen result of `batchSessionObserver.settlement`. Its in-memory proof
binds the opening and terms to that exact result. A copy lacks this proof.
Successful transactions that reference the channel must have both token balance
arrays. Empty arrays are valid. Each balance must identify its owner and mint,
including balances at an index seen before the transaction. Owner and mint must
be canonical Solana addresses. A missing or invalid transaction status or a
receipt that contradicts the finalized signature history prevents verification.
Each successful receipt in that history must list the channel as a static or
loaded account. Each receipt must have the requested transaction signature
first. For successful and failed openings, the decoded transaction must also
match the saved opening message, including when revalidating a scan checkpoint.
A valid failed transaction with a matching failure in history contributes no
balance change.

Request and key charge reviews use a historical read that stops at the verified
distribution and cannot authorize a close. Writers check subsequent receipts in
the same scan, within the observation deadline.

The seller requires its frozen charge exactly. The buyer and recovery reject any
charge above the approved total. A historical read alone does not authorize a
write. Failures use the [diagnostic envelope](diagnostics.md) without
identifiers, signatures, balances or raw errors.

After the full return is credited, the next authorized question can open a new
channel under the buyer's automatic policy. The job never retries a payment. See
[payment sessions](payment-sessions.md) for limits and close behavior.
