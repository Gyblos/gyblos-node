# ADR 0114: Separate secret masking history on a shared buyer

- Status: Proposed
- Date: 2026-12-30
- Owners: Gyblos maintainers

## Context

The buyer replaces recognized secrets with names and remembers values returned
in a reply to protect subsequent turns. Two people can use the same
[shared buyer](0113-open-gateway-free-buyers.md). The buyer's local credential
alone cannot distinguish their conversations. A value one person received could
affect the other person's next request.

## Decision

Keep a separate, bounded masking history for each connector, authenticated
account and Gateway key, with a separate Playground history per account. Derive
an opaque tag with HMAC-SHA256 keyed by the connector secret over a versioned
tuple of internal identifiers. Keep the private tag outside model input, HTTP
responses, receipts, diagnostics, billing and Analytics.

An updated native host advertises support in its private bridge handshake.
Record this capability across Durable Object hibernation. Only chat frames for a
supporting native host carry the tag. Forward it on the buyer's local POST,
never on preflight or receipt lookup. A managed HTTP merchant or BYOK provider
does not participate. A managed caller cannot select another account's history
by setting a public HTTP header. Existing desktop and CLI use stays local.

## Consequences

The native buyer process keeps up to 128 recently used scopes, each with an
independent random masking key and limits on remembered values. A request in
flight retains its own state. An evicted scope starts fresh on the next turn.
Changing the buyer, restarting it or rotating the connector secret can also
reset the history. Repeated placeholders are stable only within a retained
scope. The host can link requests with the same tag. The same scope also owns
the bounded [refused command history](0101-hide-recognized-keys.md). The
conversation match happens inside the scope. Eviction removes both histories
from lookup together.

Upgrade buyers and hosts before relying on this property. A new host paired with
an older Worker uses request-local state. An older host receives its original
frame and retains its previous behavior. See the
[operator checks](../gateway.md#shared-buyer-masking) before opening access.
