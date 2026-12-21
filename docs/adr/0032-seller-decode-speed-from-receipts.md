# ADR 0032: Publish seller decode speed from signed receipts

- Status: Proposed
- Date: 2026-12-20
- Owners: Gyblos maintainers

## Context

The explorer shows each seller's time to first token, but not how fast a seller
generates after that. Issue #1469 asks for per-seller performance: time per
output token (TPOT), tokens per second, and success rate, p50 and p95 per seller
and model, free and paid, over 24 hours and seven days. End-to-end time to first
token needs a buyer observation field and depends on #1461; it is not decided
here.

Seller-signed receipts already carry `timing.firstTokenMs`, `timing.totalMs`,
`usage.outputTokens` and `streaming`. Those values come from the seller's own
clock, cover every free and paid answer, and need no protocol change.

## Decision

Derive decode speed from seller-signed receipts in the metrics collector, and
add no field to receipts, the protocol or buyer telemetry.

Count a receipt only when it is a completed headline (bilateral or seller-only
with outcome completed), streamed, has `firstTokenMs` below `totalMs`, and has
more than one output token. For each such receipt:

- TPOT is `(totalMs - firstTokenMs) / (outputTokens - 1)` in milliseconds.
- Tokens per second is `1000 × (outputTokens - 1) / (totalMs - firstTokenMs)`.

Both are summed into histograms per seller, model, variant, quantization, paid
flag and UTC hour, using `AGGREGATES.tpotBucketsMs` and
`AGGREGATES.tokensPerSecondBuckets`. Histograms are summed bucket by bucket,
never averaged. Percentiles use the bucket edges and follow the convention that
already governs engine speed: a TPOT percentile reports the upper edge of its
bucket (the time per token can only be as large as published), and tokens per
second reports the lower edge (the rate can only be as large as published). A
TPOT percentile past the last bucket is `null`.

Store the rows hourly, like `collector_agg_seller_hourly`, so that 24-hour
windows and day ranges read the same aggregate. Bump `AGGREGATES.formulaVersion`
to 7 so every day is recomputed once.

## Consequences

- No receipt, signing domain, canonical encoding or protocol field changes. The
  stored receipt columns already hold these timings, so the one recompute covers
  every receipt the collector still keeps.
- The published figures are the seller's own measurement. A buyer cannot change
  them, and a seller can only misreport the timings it signs, the same trust
  level as the existing seller latency.
- An hour with one qualifying answer exposes its token count and speed, as the
  hourly totals already do. This is documented in the data and privacy
  reference.
- TPOT is not end-to-end. It excludes time the buyer spends before the first
  token, which the seller clock cannot see. End-to-end time to first token needs
  a buyer observation field, a protocol change with its own decision, and it
  waits for the request timing work (#1461).
- Each read of a range scans the hourly speed rows for that range. Day ranges
  and windows already scan hourly rows, so the cost matches the seller totals.
