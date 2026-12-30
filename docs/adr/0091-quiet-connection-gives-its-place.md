# ADR 0091: A quiet connection gives its place to a new one

- Status: Accepted
- Date: 2026-12-23
- Owners: Gyblos maintainers

## Context

A seller holds a limited number of connections, and a buyer's connection stays
open for a while after its last request. A new buyer could find no place
although the seller was free to answer.

## Decision

- When a connection arrives and the pool is full, the seller closes the
  connection that has been quiet longest and gives its place to the new one.
- A connection is quiet when it has served no request for at least one second.
- A connection that a request still needs is never closed for this reason.
- A peer that already holds its own connection of that kind, or that has no
  request quota left, is refused before this rule, so it cannot use it to close
  the connections of others.
- A paid connection that waits to take over from an earlier one
  ([ADR 0078](0078-a-connection-takes-over-with-its-first-request.md)) takes a
  place only with its first request. A connection that was replaced gives its
  place back at once.
- A stop connection and a recharge connection take no place, so they are never
  chosen to give one
  ([ADR 0090](0090-stop-connection-needs-a-running-answer.md)).

## Consequences

- Buyers reconnect for their next request, which costs one handshake.
- A preparation sent on a connection that was already open is sent once more if
  that connection closes. It carries no prompt and no money, so a second failure
  ends as a question that was never sent.
- Any other request sent at the same moment as the close fails like one sent
  when the 30 second limit ends. The buyer may have to settle that question with
  the seller.
- Peers that hold places and do nothing lose them.
