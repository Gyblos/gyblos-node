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

Use a signed welcome authorization on both v4 inference transports. Bind the
grant to the authenticated buyer node and reconstruct the spending terms from
the signed quote. Check the exact model and seller node pair at the seller and
at the credit service. Keep ordinary free requests zero-priced. The seller
reserves before generation and streams visible text as it arrives. It reports
measured usage at completion or recounts the generated prefix on interruption.
Complete requests retain the original report-before-delivery order. Credit
consumption produces no paid receipt.

## Consequences

The signed reservation bounds exposure. An engine failure before text costs
zero. If a provider omits final usage on disconnect and the seller cannot
recount, the reservation stays open. Guessing from bytes can overcharge the
buyer. The generation deadline leaves time for two bounded report attempts. Only
the same signed report may be repeated after an interrupted attempt. A failed
report after streaming preserves the answer and leaves a diagnostic for
reconciliation. Wallet payment always requires a separate decision.
