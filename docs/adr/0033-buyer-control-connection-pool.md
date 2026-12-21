# ADR 0033: Keep one buyer control connection per seller route

- Status: Proposed
- Date: 2026-12-20
- Owners: Gyblos maintainers

## Context

Every selection used to close the control transports it opened. A request to a
seller it had used a moment earlier paid a new QUIC handshake before its quote,
and each selection opened a connection again. A seller closes an idle control
connection after `CONTROL_CAPACITY.connectionIdleMs` (10 seconds), so a
connection kept longer than that is closed by the seller anyway.

## Decision

The buyer keeps the control transport of a seller route after a selection. A
route is the seller's node id, relay URL, direct addresses and relay mode, so a
seller that moves to another address gets a new route. The pool is held per
endpoint, so a restarted endpoint never reuses old transports. Only the free
control path (`connectFreeControl`) pools; other callers of
`connectBuyerControl` own and close their transport.

A selection takes an idle transport for its route or dials a new one. When the
selection ends without the caller cancelling, every client still held gives its
transport back, including one whose seller refused a request. The pool accepts a
transport only when it has no dial or exchange in flight and its last exchange
ended less than `BUYER_SELECTION.controlIdleMs` (8 seconds) ago; otherwise it
closes the transport and waits for its native work to settle, as closing did
before. Idle time counts from the transport's last exchange, not from the
release, so a pooled transport is closed before the seller's 10-second idle
close. The pool keeps at most one idle transport per route, the newest, and at
most `BUYER_SELECTION.maxSellers` transports in total. When the caller cancels,
every client is closed, and so is any dial the race never used.

Only the transport is reused. Each selection still makes a new control client,
so catalog and presence state stay per selection. Each exchange still verifies
the remote node id, the signatures, the quote and the identity.

## Consequences

- A request to a seller used within 8 seconds reuses its connection: on the
  native loopback fixture, a second selection adds no connection on the seller
  side.
- A request after a longer gap dials again, as before.
- Closing the endpoint at shutdown closes the pooled connections, and the idle
  timers are unref'd, so an idle pool does not keep the process alive.
- A transport with a dial or exchange still in flight is never pooled, so a
  later selection never inherits a local `LIMIT` from it.
- An idle pooled connection holds the seller's one control connection slot for
  this buyer node. A dial to the same seller on another route key, for example
  through another relay URL, is refused until the pooled one closes, at most 8
  seconds. Concurrent selections to one seller behave as before.
- Rejected: pooling whole clients, which would carry catalog state across
  requests and need its own staleness rules; and keeping connections past the
  seller's idle close, which would only dial again on the seller's side.
