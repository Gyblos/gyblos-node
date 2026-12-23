# ADR 0038: Publish each seller's end-to-end time to first text from buyer observations

- Status: Proposed
- Date: 2026-12-21
- Owners: Gyblos maintainers

## Context

Issue #1469 asks for per-seller performance, including the end-to-end time to
first token: what a buyer waits from sending a request to seeing the first
answer text. ADR 0033 publishes decode speed from seller-signed receipts, but
the seller clock starts when the seller receives the request. It cannot see
seller selection, quotes, payment-session setup, channel opening, chain reads or
the network path before the request reaches the seller.

The buyer endpoint already measures this time. Its request timer marks the first
answer text, and the sealed private diagnostic timing carries `firstTextMs`
(#1461). That record is local only. The buyer's content-free observations,
uploaded to the metrics collector, carry the attempt's total time and its first
token from the attempt's start, not from the request's arrival.

## Decision

Add an optional `firstTextMs` to buyer `completed` and `failed` telemetry
events: whole milliseconds from the buyer endpoint receiving the HTTP request to
the first answer text the buyer receives from the seller. It is absent when no
text was delivered, without streaming, and outside the buyer endpoint (no
request timer). It is taken before the buyer applies the caller's stop
sequences: the figure ranks sellers, and a buyer-side filter that holds back or
drops text is not the seller's delay.

- `RequestTimer` gains a read-only `elapsedTo(mark)`. The buyer's observer reads
  the ambient timer's `first-text` mark when it emits the terminal event, so
  free and paid requests use the same code. The accessor changes no record and
  reads nothing after a clock failure.
- Core telemetry validates the field as a non-negative integer and refuses it on
  seller events. The collector's ingest already refuses any field core does not
  declare, so an older collector refuses uploads that carry it.
- The collector joins each buyer event to its headline receipt (same request,
  seller and buyer), as the per-model observations do. Only streamed requests
  count, and each receipt adds at most one sample, the lowest. Samples go into
  latency histograms per seller, model, variant, quantization and paid flag: an
  hourly table (`collector_agg_seller_first_text_hourly`) that windows read, and
  a daily table (`collector_agg_seller_first_text_daily`) summed from the day's
  hourly rows, which day ranges read. `AGGREGATES.formulaVersion` 8 recomputes
  every day once.
- The seller stats answers carry `firstText` per model side (p50 and p95 as
  bucket upper bounds). The explorer's seller models table showed it until the
  redesign of 2026-12-22; it now shows only the seller's own first token, and
  the figure stays in the public stats API.

Signed receipts, signing domains and canonical encodings do not change; the new
field is a telemetry event field.

## Consequences

- The figure is the buyer's own measurement, not signed by the seller, so it is
  not verified. A buyer can report any value for its own requests, but only for
  requests with a headline receipt from that seller that names that buyer, and
  at most one sample per receipt. A receipt the seller reports alone is the
  seller's own claim, so a seller can add samples for itself through buyer keys
  it controls. Anyone making many requests to a seller, including from many
  NodeIds, can outnumber the honest samples of a seller with little traffic and
  move its p50 and p95. The data and privacy reference says the figure is
  reported by buyers and not verified.
- It includes time a seller does not control (selection, quotes, channel
  opening, chain reads). It describes what buyers wait for at that seller, not
  only the seller's speed; the seller's own first token and decode speed stay
  next to it.
- The collector must be deployed with migration 0018 before buyers that send the
  field are released. Otherwise the whole observation upload is refused and the
  buyer drops those observations.
- A new hourly publication of an observation-based figure: an hour with one
  qualifying answer exposes that answer's time, as the hourly totals already do.
- Each aggregated day adds four statements and reads the day's completed and
  failed observations once more through the type index, as the per-model
  observations already do.
