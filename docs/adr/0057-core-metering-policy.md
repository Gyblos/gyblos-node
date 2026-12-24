# ADR 0057: Keep metering policy in core and tokenizer preparation in buyer

- Status: Accepted
- Date: 2026-12-24
- Owners: Gyblos maintainers
- Scope: ownership of paid metering policy, tokenizer preparation and the
  synchronous meter port used by payment-session composition.

## Context

ADR 0056 requires exact per-profile tokenizer evidence and rejects one mutable
process-wide meter. The first implementation also left the pure rule that
matches a quote's metering mode to its model in `protocol/models`, while async
tokenizer loading shared a module with buyer startup and quote preflight. Node
declared the meter shape in more than one options interface. That blurred the
difference between catalog/wire contracts, pure policy and buyer orchestration.

## Decision

- `packages/protocol` owns the model catalog, pinned artifact metadata and the
  SDK-free `ChatTokenizer`, `MeterFor` and `MeteringPorts` contracts. The port
  union requires a direct meter, a model/mode lookup, or both; production buyer
  composition supplies the lookup.
- `packages/core/src/session-input.ts` owns the pure policy that matches
  metering mode to pinned-tokenizer support, together with recount, context and
  budget decisions. It may query protocol catalog data, but has no filesystem,
  SDK, network or private clock/random source.
- `packages/buyer/src/session-meters.ts` owns asynchronous tokenizer loading,
  the per-profile preparation cache, `SessionMeter` and chosen-meter
  preparation. `session-requirements.ts` keeps startup and quote-preflight
  orchestration and imports the loader type; `BuyerStartupOptions` extends
  `MeterStartupOptions`.
- `packages/node` composes those ports and the core policy rather than declaring
  another meter shape or a second mode/matching policy. `packages/payments-upto`
  continues to own financial channels, journals, settlement and recovery.
- CLI, desktop and other apps consume the public buyer APIs. They do not acquire
  tokenizer-matching, listing-expiry or payment policy of their own.

A catalog pin identifies the public tokenizer and template used for exact
recounting regardless of the serving engine; a model without a pin remains
declared-usage only.

This is an ownership move, not a protocol change: wire values, signing bytes,
error codes, journal formats, local paths and existing test names and counts
stay unchanged.

## Consequences

A change to accepted metering behavior starts in core with a failing policy
test. A new tokenizer artifact or renderer starts with protocol catalog/profile
evidence and its adapter, while preparation and cache behavior starts in buyer.
Node and apps can be reviewed for composition without searching them for a
second economic rule. The separation makes the ADR 0056 per-profile guarantee
easier to preserve: async preparation remains in buyer, and paid host lookup
remains synchronous and fail-closed after that preparation.

Chosen-meter preparation still loads a pinned tokenizer before asking a seller
already known to be paid for a short-lived quote. This local prerequisite fails
before channel preparation with the content-free tokenizer error; underlying
exceptions are not serialized.
