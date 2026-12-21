# ADR 0033: Publish seller decode speed from signed receipts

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

Both are summed into histograms per seller, model, variant, quantization and
paid flag, using `AGGREGATES.tpotBucketsMs` and
`AGGREGATES.tokensPerSecondBuckets`. Histograms are summed bucket by bucket,
never averaged. Percentiles use the bucket edges. A TPOT percentile reports the
upper edge of its bucket (the time per token can only be as large as published)
and is `null` past the last bucket. Tokens per second reports the lower edge of
its 5th percentile, not the 95th: 95% of answers ran at least that fast, which
is the slow tail in the same direction as TPOT. The 95th percentile of speed
would read as the fast tail and mislead.

Store the rows twice, as the existing seller aggregates are stored: a daily
table (`collector_agg_seller_speed_daily`) that day ranges read, and an hourly
table (`collector_agg_seller_speed_hourly`) that the 24-hour windows read. Bump
`AGGREGATES.formulaVersion` to 7 so every day is recomputed once.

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
- Day ranges read the daily rows, which are as large as the existing daily
  seller rows, and windows read the hourly rows, as the seller windows do. An
  exact model read filters on the model key through an index, as the daily
  seller aggregate does.
