# ADR 0036: Refresh recently used sellers' snapshots and identity in the background

- Status: Proposed
- Date: 2026-12-20
- Owners: Gyblos maintainers

## Context

A buyer reuses a seller's verified catalog and presence while both stay valid
for at least 15 more seconds (`BUYER_SELECTION.snapshotMarginMs`), and a
registry binding for 5 minutes (`BUYER_IDENTITY.freshLookupMs`). A presence
lives 90 seconds, so about once every 75 seconds a request to a seller paid
inline for a control connection and a catalog and presence read. Every 5 minutes
it paid for a chain read of the seller's registry binding before it could quote.

## Decision

A running buyer refreshes, in the background, the sellers that won a selection
in the last 10 minutes, at most 8 (`BUYER_SELECTION_REFRESH`):

- every 5 seconds it checks each seller in turn, one at a time, so at most one
  control connection and one registry read are in flight;
- a snapshot is read again when it would leave the reuse window within 15
  seconds, which is 60 seconds into a 90-second presence;
- a binding is read again in the last minute of its reuse
  (`BUYER_IDENTITY.refreshLeadMs`); a reuse of one minute or less is never
  refreshed;
- no seller's refresh starts while a selection is quoting in that buyer (one
  already running finishes), and the refresh stops when no seller is left and
  closes before the buyer's endpoint;
- the identity step runs first, and the snapshot is read only while the seller
  is still admitted; each step has its own 10-second bound. Discovery, which
  runs before quoting, is not covered by the pause.
- A timed-out background dial is closed when it settles but is not marked as
  retiring: marking it would exclude the seller from the next selection, which
  would turn a background failure into a cost for the seller.

The reads and checks are those of a request: `verifyPublicV2` on catalog and
presence, durable discovery (`observeVerified`), and for identity a fresh
`readRegistryIdentity` committed through the same durable decision. Only a
definite answer is committed: a read that fails or comes back unavailable leaves
the kept binding as it was, to be used for the rest of its reuse window. No
reuse window gets longer. Every request still checks identity against the
durable state, the price guard (`priceCeilings`, `maxAtomic`), the quote
(`acceptControlQuote`) and the seller's replay rule.

A background failure costs the seller nothing: no cooldown, no failure count, no
stats change. The seller is dropped from the refresh, and the next request reads
inline, as before this decision.

## Consequences

- A warm request to a recently used seller usually needs only the quote round
  trip before inference.
- A seller gets one more catalog and presence read per active buyer about every
  minute, and the identity RPC one more binding read per recently used seller
  about every 4 minutes. The caps (8 sellers, 10 idle minutes) bound both.
- The refresh connection holds a seller connection slot only for the read and is
  closed right after it.
- With #1462 (no chain reads before the answer on warm paid requests), the
  periodic registry read moves off the request path, so a warm request does not
  wait for it. A request after a restart, or after a failed background read,
  still reads inline.
