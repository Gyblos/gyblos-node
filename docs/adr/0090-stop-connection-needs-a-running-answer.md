# ADR 0090: A stop connection needs a running answer

- Status: Accepted
- Date: 2026-12-23
- Owners: Gyblos maintainers
- Extends: [ADR 0047](0047-stopped-answer-pays-delivered.md)

## Context

A buyer sends its stop notice on a connection of its own. The seller accepted
that connection from anyone, and it took one of the places of the seller's
connection pool. Any peer could hold one more place than before, and a buyer
could not stop its own answer when the pool was full.

## Decision

- The seller accepts a stop connection only from a peer whose request it is
  running or serving at that moment. A request is served from the moment the
  seller accepts its stream, so a notice may arrive while the request still
  waits for its turn. The seller checks this when the connection arrives and
  again for each notice.
- The connection takes no place in the pool. A peer still holds at most one, the
  per-peer attempt limit still applies, and an idle one closes after five
  seconds.
- A recharge connection ([ADR 0065](0065-recharge-an-open-channel.md)) follows
  the same idea: the seller accepts it only from a buyer that has an open
  channel with it, and it takes no place in the pool. A buyer with an open
  channel can recharge when the seller is full.
- The stop connection ends with the paid connection of that buyer, or when the
  seller finishes the last request that was still in progress on it.
- When the seller closes the connection because nothing of that buyer is
  running, the buyer reads "not running" and tries again until the answer ends
  or its time to stop runs out. It keeps the same connection while the seller
  accepts it, and doubles its pause after each refused one, up to one second. A
  refused protocol still cuts the paid connection at once, as with an earlier
  seller.

## Consequences

- A buyer can always stop its own answer, also when the pool is full. The three
  connections per request that [ADR 0049](0049-seller-generation-slots.md) keeps
  as a minimum no longer include the stop notice.
- A notice that arrives before the seller starts the request costs one
  connection. One that arrives before the request itself costs a few, with
  growing pauses.
- A peer loses its stop connection together with its paid connection, so these
  connections cannot fill the list of buyers that the seller remembers.
