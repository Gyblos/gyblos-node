# ADR 0112: Attribute interleaved approvals to one receipt per request

- Status: Proposed
- Date: 2026-12-30
- Owners: Gyblos maintainers
- Scope: Completed recounted streams on a shared session/7 channel.

## Context

[Block approvals](0108-interleaved-block-approvals.md) can alternate between
requests while the channel total increases. The seller may approve blocks for A,
B and then A again. A v2 receipt attests one continuous range. Inferring A's
start from the last authorization minus the whole cost assigns some of B's
charge to A and can move a rounding unit of the channel fee. A receipt per block
would also inflate the request count.

## Decision

Sign one receipt per completed request, using v3 only when the request's
accepted charges occupy separate ranges of the same channel. Each peer records
the deltas it accepted, coalesces adjacent charges and preserves the gaps in a
bounded list. The amount and the fee each sum over the covered ranges. The buyer
requires an exact match to its own allocation before countersigning. The
[wire specification](../../packages/protocol/SPEC.md#paid-receiptv3-interleaved-approvals)
defines the caps, signature domains and continuity rules.

Keep existing receipts for free and contiguous paid activity. Send a split
record only to a buyer that requested it or to a collector advertising support.
Never translate a split into a fictitious v2 range or a series of unrelated
receipts. No new payment message, channel state, key or settlement step is
required.

## Consequences

The collector can count a bilateral split once under the existing request key.
The signed ranges expose intervening amounts to the receipt's readers. They
carry no other request identifiers. Public statistics contain aggregates only.

A missing approval, incomplete terminal exchange or allocation beyond the record
limits can leave a gap in receipt coverage. Neither statistics nor receipt
exports can infer settlement from such a gap. Keep billing independent of
receipt work. Failure to store, sign, exchange or upload cannot retry a prompt,
change the charge or hold a generation slot.

Upgrade collectors and their private readers before enabling concurrent receipts
on nodes. Old collectors leave split entries pending while legacy traffic
continues. A journal containing v3 requires a capable reader. Follow the
[rollout procedure](../receipts.md#rolling-out-split-receipts).
