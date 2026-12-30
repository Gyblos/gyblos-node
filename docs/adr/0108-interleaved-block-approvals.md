# ADR 0108: Serialize block approvals across independent inference streams

- Status: Proposed
- Date: 2026-12-28
- Owners: Gyblos maintainers
- Scope: Opt-in buyer, pool, seller host and Iroh experiments with test tokens.

## Context

[Whole-request reservations](0106-concurrent-channel-reservations.md) share
collateral, but one slow stream can still monopolize the payment writer. An
overlapping request changes the channel total between two prefixes of the first
request. Subtracting the starting channel balance attributes the other request's
work to the wrong API key.

## Decision

Keep the default protocol unchanged. Use a separate experimental Iroh ALPN
(`gyblos/session/7`) between explicitly configured peers. The authenticated pair
owns one connection. A request owns its stream, deadline, reservation and
verification context. A stream reset is local. Financial management remains
exclusive. Enforce the seller's compute limit independently of collateral.

Use the channel's latest acknowledged amount C and the request's own previous
accepted charge P. For a verified new prefix costing Q, approve C + Q − P.
Validate the request identity, prefix chain, usage, limits and resulting total
before signing. Serialize checkpoint preparation through durable acceptance and
the buyer's acknowledgement of the server ACK. Release the writer before waiting
for downstream consumption. Preserve the sealed terminal exchange.

Bound eligibility for the shared writer before creating a checkpoint turn. Give
each session as many checkpoint places as its existing pending-operation limit,
currently 32. Assign a released place to the waiting checkpoint with the
earliest scheduling deadline. Preserve arrival order for ties. After model
return use the existing request deadline, including the session cutoff. A long
response can otherwise lose its final turn to newer short calls. While a text
callback is blocking a live generation, take the earlier of that deadline and
the request start plus the default generation budget for its input and output
limits. This conservative estimate accounts for adapters whose silence clock
continues during a callback. It only ranks waiting checkpoints. The adapter
retains its own timeout and progress handling. Until a place is available the
checkpoint has no writer turn and cannot compute its cumulative base. This
bounds the number of admitted checkpoints ahead of a new reservation even as
hundreds of generations finish. Return a place exactly once, on the ACK callback
or on exit. The active request limit still bounds the number waiting. Keep the
offer lifetime unchanged and check it again at the start of a window
reservation. Expiry after a grant must never invalidate an existing approval.

On a shared writer, adjacent admissions can run together. A checkpoint waits for
the preceding admissions to finish. Any new admission seals the preceding
checkpoint queue. Never overtake that barrier or preempt an active exchange. For
ready checkpoints in one queue, preserve arrival order within each of two
classes, first prefixes and continuations. When both have work, schedule at most
two first prefixes before the oldest continuation. Serve either class
immediately when the other is empty. This bounds preferential service without
changing token targets, signed deltas or per-request order. Compute the
cumulative base only when a checkpoint owns the writer. Release once on the
acknowledgment callback or on exit, including cancellation and error.

Only an accepted signed prefix may survive interruption as a charge. Release the
residual maximum for that request once the prefix is unambiguous. A lost ACK
requires recovery of the existing signed voucher. Never sign an unseen suffix on
restart. Preserve
[seller-scoped doubt](0050-payment-in-doubt-blocks-one-seller.md).

For a windowed voucher the facilitator verifies the new delta Q − P against the
already settled amount. An identical retry adds zero and still requires
signature verification. For incremental closure apply
[the account settlement rule](0085-channel-close-from-account-state.md). Use the
distributed account's settled amount for the charge and verify the refund
separately. A partial token movement cannot prove closure. The lab also checks
each distribution against independent account balances. Keep an unknown refund
distinct from a zero refund and an unproven accounting estimate distinct from an
accepted receipt.

The application pool keeps the original durable intent until the group drains.
Each additional dispatch requires its own authorization and child journal
reservation. Joining requires the same open seller and owner and a live block
execution. Use a verified window to expand router capacity. Keep one owner for
opening, renewal, return and close. While the first call has yet to dispatch,
queue distinct requests per seller in arrival order. Bound the pool backlog by
the default 128 waiters or the larger proposed window minus one, at most 499
waiters. Bound each wait by the opening deadline. Each waiter can cancel
independently. Allow a waiting caller to join a streaming delivery within the
negotiated [pool width](0109-channel-capacity.md). Recheck expiry, authorization
and seller uncertainty before dispatch. Never replay a cancelled prompt or
create a second deposit for a waiting caller.

Advertise the existing stop and top-up protocols alongside session/7. Neither
control operation opens a sequential execution path on a window-only endpoint.
Only a recharger that explicitly supports a shared window can participate. The
buyer retains its existing budget and continuation policy. Share one recharge
attempt per channel and check for outstanding reservations and unacknowledged
signatures again before signing. Requests may use confirmed capacity while a
top-up is pending. A landed deposit without seller acknowledgement remains
unavailable for new reservations.

Allow a read-only snapshot beside a running block request. A remote refusal
before output can release an unsigned request alongside a sibling only when the
channel and cumulative amount match. Recheck the current journal inside the
release operation. For an admitted request the remaining seller reserve must
match the other local holds. Concurrent busy or expired refusals before
admission can leave several unsigned holds known only to the buyer. With an
explicit absence proof for this request the seller may report less in that case,
down to the outstanding reserve of acknowledged siblings. Reject any excess.
Check the exact request and digest and reject any pending or accepted checkpoint
for that request. A live sibling cannot clear the seller's blocked state. Keep
the durable marker through recovery while any child needs proof.

A healthy sibling may advance the cumulative amount or finish between the
seller's reply and the buyer's durable write. If a counted refusal or a
confirmed interruption loses this race, refresh only the read-only absence
proof. Bound those reads by the proof budget and channel lifetime. Require the
same open channel, target and recorded release digest on every refresh. Never
resend the execution, signature or stop as part of that refresh.

Several unbilled requests can disappear from the seller before the first buyer
write. Collect only simultaneous named refusals for this buyer outside the
writer. The optional local block-buyer port can publish all releases together
only for distinct requests with matching seller totals. Verify each unsigned
hold and its maximum, each digest and target, the channel and the remaining
reserve again under the writer. Publish all release markers in one journal
update. A missing proof, pending checkpoint, accepted prefix or unexplained
difference keeps the affected holds for reconciliation. This changes neither the
peer protocol nor the journal format. The sequential and pre-admission refusal
paths remain independent.

Before admitting a new concurrent block request, budget one full checkpoint per
active request, the terminal bills that must stay whole and the existing closing
allowance. If a deposit permits charges too large to fold, allow for every live
terminal bill. Reject a request that cannot fit before publishing a reservation.
Keep the journal limit and sequential admission unchanged.

A folded row records the request charge. Completion order cannot reconstruct the
channel balance at reservation or at the final signed block. Store those two
values as a pair for each recent concurrent row in a suffix aligned to the
newest rows. Drop the oldest pairs first under byte pressure. Retain the
required replay rows. Without a pair, including in older concurrent journals,
withhold reference-specific proof. Sequential journals keep their existing
encoding. An older strict reader rejects the new optional field. Reconcile and
retire affected journals before downgrading. Never edit a live journal.

## Consequences

The seller must opt in with `[limits].session_window`. Generation capacity by
itself never enables this profile. A dedicated laboratory service can bind only
the window protocol. A seller that tracks each channel's profile can also accept
`/4` and `/6` on its endpoint. A buyer requests `session_window_v1` on eligible
recounted offers. The signed response binds that option to `blockWindow` before
funding. The seller records this width in each new channel's journal, including
the initial reservation during a crash. Restoring a channel uses the recorded
value. The connection protocol must match that profile for inference and for
recovery. Legacy sequential journals keep their original shape. A reopened
journal retires acknowledged prefixes without a later pending checkpoint. Only
an existing signed voucher can be retransmitted. A remaining unsigned hold
requires independent settlement before reuse. Before public activation, verify
older buyers alongside new ones and check per-key settlement after history
compaction. Legacy receipt schemas assume contiguous spending. Do not infer
per-request totals from a partially settled aggregate. See
[validation](../channel-concurrency-lab.md).
