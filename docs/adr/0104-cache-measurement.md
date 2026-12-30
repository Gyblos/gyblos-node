# ADR 0104: Measure cache reads independently of the seller's price

- Status: Accepted
- Date: 2026-12-29
- Owners: Gyblos maintainers

## Context

A free seller can report cache reads. A paid seller can report them even if it
offers no discount. Buyers need to distinguish a measured miss from an engine
that never supplied a usable count.

## Decision

Negotiate `cache_usage_v1` independently of the
[optional read rate](0103-cache-read-pricing.md) and of a session window.
Without the option, omit the extra fields even for zero. With agreement, include
a usable count in the terminal usage. Keep the
[seven-day seller summary](0081-measure-cached-input-locally.md) local.

- Bound the count by reported and billable input. Keep zero for a measured zero.
  Omit an unknown count from ordinary results. The negotiated welcome report
  requires an explicit `null` for unknown. The gateway can store an unknown
  measurement as `null`.
- For an answer cut before measurement with a quoted read rate, the full input
  count records the billing rule. It cannot establish a physical hit.
- Include the same count in a signed receipt when one is produced. Check the
  presence and exact value before countersigning, even if the amount is
  unchanged. Keep cached text, prefix identifiers and provider cache keys out of
  this evidence.
- For gateway activity, divide the sum of reads by the sum of input on requests
  with counts. Show coverage. Include unmeasured requests in total usage but
  exclude them from that ratio.

## Consequences

A buyer can compare counts and charges without inferring reuse from a repeated
prompt. The collector can receive the count in a signed record. Earlier peers
keep their previous result format. The credit service needs support for the
negotiated report before sellers use it. See the [receipt rules](../receipts.md)
and [compatibility checks](../network-compatibility-cache.md).
