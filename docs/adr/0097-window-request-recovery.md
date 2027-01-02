# ADR 0097: Match releases and final charges to individual window requests

- Status: Proposed
- Date: 2026-12-28
- Owners: Gyblos maintainers
- Scope: Local buyer admission, experimental session/7 and finalized payments.

## Context

Two requests with the same ceiling can leave the same aggregate reserved amount
while different requests are still live. The buyer can also persist a signature
before the seller accepts it. An interrupted request's previous block may
predate another request's last accepted charge. Neither the size of a hold nor
that earlier cumulative total identifies a request.

## Decision

Use the existing bounded buyer FIFO for waiting on a full matching negotiated
window. The application opts in. Respect expiry, cancellation, the opening
deadline and the backlog bound from [ADR 0109](0109-channel-capacity.md). Keep
seller admission independent and reject overflow at the seller.

Distinguish three situations.

1. Before submission, release only a fresh local grant for this request,
   including a late grant after cancellation. Preserve the original failure on
   cleanup errors and leave uncertain holds committed.
2. After an explicit refusal with no delivered output, check the open channel
   and agreed total. Ask for absence of the refused request by ID whenever
   either side reports other reservations. A zero seller reserve alone cannot
   clear a refusal beside an acknowledged live prefix. Check the proof against
   the current journal when releasing the request, as described in
   [ADR 0108](0108-interleaved-block-approvals.md).
3. If an execution may have been sent without a reply, stop only that ID.
   Require the seller's persisted release digest matching the original request
   before freeing an unbilled hold. During recovery recheck the seller's
   remaining reserve against the current journal for each release. Local
   unsigned holds without proof stay committed even if the seller does not
   report them. Reject an excess or a shortfall against acknowledged siblings.
   An execution still in flight may be absent at the time of a query. Never
   infer a release from a different request, a missing digest or a transport
   timeout.

The optional `absentRequestId` in a window SNAPSHOT names the original
execution. Check the authenticated peer, request digest, channel, open state and
exact echo. The seller checks its live executions and journal before answering.
It can include `releasedDigest` for a recorded release. A plain response from an
earlier peer cannot satisfy a targeted query. The ordinary snapshot and close
contracts retain their original shape. No prompt or credential goes into the
proof.

Keep the [terminal exchange](0054-seller-turn-covers-the-answer.md) intact. For
an ordinary interrupted prefix or an already accepted signature, recover the
existing authorization without another inference. Never send an unseen terminal
block's signature to a seller that did not accept it. Require a verified final
settlement for the original channel. With a single pending signed delta, let S
be the buyer's signed cumulative total, Q this request's signed charge and P its
previous accepted charge. The two provable outcomes are S and S − (Q − P). In
the second case assign P to that one request. Keep each other request's proven
amount. Verify request, key and generation bindings. Withhold attribution if the
chain or retained rows do not support the split.

The [native close rule](0085-channel-close-from-account-state.md) counts the
signed ceiling against buyer and key budgets if the distribution cannot be
recovered after the account disappears. That conservative expense is not
evidence of a seller payment. A managed receipt must require a proven charge
before acknowledging a lost response.

Keep execution diagnostics separate from that proof. Bind the failing phase to
the seller's local execution attempt through its asynchronous call chain. The
same exception can be reused by concurrent calls and a channel can carry several
active requests. Neither is a safe key for attributing a failure. Retain the
specific payment write or stream failure when an outer layer maps it to a
generic code. A model interruption recovered by the stop protocol must leave a
later payment failure visible. Use the existing local correlation ID and bounded
phase catalog. Never include a request ID in the record or use a diagnostic to
authorize a release, retry or charge.

## Consequences

An uncertain amount stays committed until its owner has evidence. A failed
client call alone implies neither a charge nor a refund. Track aggregate
progress separately from signed, accepted, acknowledged and released amounts per
request. Check both journals and the independent settlement before declaring
recovery. See the [acceptance record](../channel-acceptance.md).
