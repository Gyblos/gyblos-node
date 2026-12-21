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

The buyer keeps the control transport of a seller route after a selection that
finished healthily. A route is the seller's node id, relay URL, direct addresses
and relay mode, so a seller that moves to another address gets a new route. The
pool is held per endpoint, so a restarted endpoint never reuses old transports.

A selection takes an idle transport for its route or dials a new one. When it
ends, a client whose request succeeded or was not cancelled gives its transport
back. A client that failed, or that was cancelled, is closed. A pooled transport
is closed after `BUYER_SELECTION.controlIdleMs` (8 seconds) without use, which
stays under the seller's 10-second idle close. The pool keeps at most one idle
transport per route and at most `BUYER_SELECTION.maxSellers` transports in
total.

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
- A transport that is in use is never handed to a second request, because one
  control transport carries one exchange at a time.
- Rejected: pooling whole clients, which would carry catalog state across
  requests and need its own staleness rules; and keeping connections past the
  seller's idle close, which would only dial again on the seller's side.
