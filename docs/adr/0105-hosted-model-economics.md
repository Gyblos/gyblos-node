# ADR 0105: Keep upstream cache controls and model economics private to the seller

- Status: Accepted
- Date: 2026-12-29
- Owners: Gyblos maintainers

## Context

[ADR 0104](0104-cache-measurement.md) makes a cache read visible even if it does
not change the price. A hosted model can also incur cache creation costs, extra
reasoning tokens and output the buyer never receives. Those costs belong to the
seller. A promotion can consume upstream capacity without producing a channel
payment.

## Decision

Make provider-side prompt caching an explicit choice per engine. For a
compatible Chat Completions provider such as Mistral, send an opaque routing
hint derived from the authenticated buyer peer with a random secret per live
offer. For Anthropic Messages, request the default ephemeral cache. Neither path
forwards an arbitrary buyer-supplied cache key or control. A shared buyer can
represent several Gateway users. The hint cannot enforce tenant isolation or
guarantee a cache hit.

Keep the upstream tariff private and optional. Use integer arithmetic at twelve
decimal places in USD for cost estimates. Assume a dollar per USDC and use the
operator's configured rates. On a completed engine call, price fresh input,
reads and writes as disjoint subsets of all input. Include separately reported
output and withheld tool output once. Use ordinary input cost when a cache
breakdown is unavailable. Invalid or incomplete usage cannot justify a discount
or extra buyer charges.

Estimate net channel revenue by subtracting the protocol fee from the bill. For
a completed windowed request, sum the fee increments across its accepted
checkpoints at their actual cumulative balances. Other requests can interleave
their approvals on the same channel. Treating the entire charge as a single
interval can assign the wrong fee. Keep a running sum. An incomplete request or
missing usage yields no earnings estimate. See
[concurrent receipts](../receipts.md#concurrent-block-receipts). Free and
welcome responses contribute zero revenue. Settlement can occur later.

Keep daily totals, missing observations and the latest sample per model in the
seller's private `offer-earnings.json` for seven UTC days. The tariff, target
margin, estimates and provider cache keys stay out of the catalog, policy
declaration, quote and receipts. A reporting failure cannot change generation, a
bill, a voucher or the payment journal.

An optional target gross margin raises the effective net rates at configuration
load. The regular input floor covers writes and any read cost. Raise a separate
read rate only if the seller already quotes one. Keep higher manual rates.
Compare the final quote after coupons against the floors with the same fee as
the catalog. Refuse a shortfall before redeeming the coupon. The catalog carries
only ordinary input and output rates. A separate read rate requires
`cache_usage_v1` in the signed private offer.

## Consequences

Recheck and reload configuration when the provider changes its tariff.
Historical samples retain the costs used at the time. A tariff floor cannot
guarantee a profit on an interrupted or capped request, a delayed or missing
approval, or undisclosed provider usage. The estimate excludes fixed costs,
foreign exchange and charges outside the configured token rates. Reconcile
against upstream invoices and settlements before relying on any margin.

See the [operator settings](../configuration.md#cost),
[seller report](../running-a-node.md#seller-status) and
[acceptance checks](../gateway-free-acceptance.md#hosted-models-and-seller-earnings).
