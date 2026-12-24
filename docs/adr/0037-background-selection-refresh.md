# ADR 0037: Refresh recently used sellers' snapshots and identity in the background

- Status: Proposed, amended by [ADR 0051](0051-shared-control-connection.md)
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
- a selection has priority: no seller's refresh starts while one is quoting in
  that buyer, and a selection that starts during a background catalog and
  presence read cancels it and waits until the buyer has closed that connection
  before it dials. It does not wait for the step's durable discovery check and
  cache write, which take no signal and run after the connection is closed. A
  seller admits one control connection per buyer (`maxPeerConnections`), so a
  background connection still open would make the seller close the selection's
  connection, and the quote would count as the seller's failure. A cancelled
  read keeps the seller in the refresh. An identity read in flight is left to
  finish, since it holds no seller connection, and the snapshot read after it is
  skipped while a selection runs. The refresh stops when no seller is left and
  closes before the buyer's endpoint;
- the identity step runs first, and the snapshot is read only while the seller
  is still admitted; each step has its own 10-second bound. Discovery, which
  runs before quoting, is not covered by the pause.
- A background step closes its connection but does not wait for a native dial to
  settle: the client's own lifetime closes a dial that completes late, so a slow
  seller holds neither the next seller's refresh nor the buyer's shutdown.
- A timed-out background dial is not marked as retiring: marking it would
  exclude the seller from the next selection, which would turn a background
  failure into a cost for the seller.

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
  closed right after it, or as soon as a selection starts.
- One edge remains: a background dial still in its handshake when a selection
  cancels it can complete at the seller after the selection's dial starts. The
  buyer closes it at once, but for that moment the seller may refuse the
  selection's connection. Waiting for native settlement would close the edge but
  would hold every selection behind a slow seller's dial.
- With #1462 (no chain reads before the answer on warm paid requests), the
  periodic registry read moves off the request path, so a warm request does not
  wait for it. A request after a restart, or after a failed background read,
  still reads inline.
- A refresh can store a seller's newer catalog while a paid request is running
  on a quote selected under the older one. The catalog digest is therefore
  checked only at selection. The checks repeated during the request still refuse
  a seller that is no longer listed, has another owner, has expired, or is
  withdrawn or conflicted with no newer catalog, but they accept the same owner
  and node publishing a newer catalog. The quote that binds the money is still
  verified on every check: its signature under the owner, its expiry (never
  later than the catalog it was selected under) and the channel terms. So a
  quote stays usable for at most its own lifetime after a renewal.
