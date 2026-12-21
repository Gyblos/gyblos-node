# ADR 0044: Reserve welcome credit against a signed seller quote

- Status: Accepted
- Date: 2026-12-21
- Owners: Gyblos maintainers

## Context

The four designated sellers list priced models. A buyer can use a shared
promotional balance without opening a payment channel. A model name alone cannot
identify the seller, and a disconnected stream can leave both parties without a
final token count.

## Decision

Use a signed welcome authorization on the complete inference transport. Bind the
grant to the authenticated buyer node and reconstruct the spending terms from
the signed quote. Check the exact model and seller node pair at the seller and
at the credit service. Keep ordinary free requests zero-priced. The seller
reserves before generation and reports before publishing text. Credit
consumption produces no paid receipt. The generation deadline leaves time for
two bounded report attempts and the transport write. Missing that deadline
triggers a zero-usage report. A disconnect after settlement can still prevent
delivery of a completed answer.

## Consequences

A client waits for the complete answer. If generation fails, no output has been
published and the seller can report zero usage. If the report response is lost,
only that signed report may be repeated. A crash after reservation can leave
credit reserved. The operator must investigate before releasing it. A wallet
payment always requires a separate decision.
