# ADR 0023: Deliver model reasoning as bounded output on session/4

- Status: Accepted
- Date: 2026-12-18
- Amended by: [ADR 0056](0056-reasoning-levels-from-agents.md), which ends the
  interim buyer refusals
- Owners: Gyblos maintainers

## Context

Hosted OpenAI-compatible providers can think before they answer, and by default
they do. The provider bills the reasoning tokens as output tokens. The seller
used to read only the visible answer, so the reasoning text was never delivered,
and the declared-usage bound (delivered bytes) did not cover the billed tokens.
A seller that answered honestly then looked like it overbilled, and the buyer
stopped using it. Turning thinking off at the provider was the interim fix
([ADR 0019](0019-hosted-thinking-off-opt-in.md)).

ADR 0001 already requires that a provider's reasoning levels map to verified
protocol levels, and that a recounted bill never assumes hidden reasoning.

## Decision

Reasoning is delivered output on the paid session/4 path, and it is bound to the
quote that was signed for the request.

- A session/4 quote carries its reasoning level (`off`, `low`, `medium`,
  `high`). Only a quote whose level is not `off` may deliver reasoning. A buyer
  refuses a `reasoning` stream event, or a terminal `reasoning` value, on an
  `off` quote. Until the buyer surfaces reasoning, a buyer also refuses a
  `reasoning` stream event on a non-`off` quote (interim: see Consequences).
- The stream gains a `reasoning` event with the same shape, event bound and
  sequence as `delta`. The terminal's `reasoning` must equal the joined
  reasoning events, and its `text` must equal the joined `delta` events in the
  session/4 stream terminal.
- Reasoning and text share one output bound of 256 KiB, the existing
  `FREE_EXECUTION.outputBytes`. Each event is at most 8 KiB.
- The free execution result (`gyblos/free/4`) and the session/6 checkpoint never
  carry reasoning.

The protocol identifiers, signing domains and the existing vectors do not
change. New vectors are added as `batch-stream-reasoning-v4.json`.

## Alternatives considered

- A new session version. Rejected: the level is already bound in the signed
  quote, so a version change would only move the same check.
- Reasoning inside the text, for example with a think tag. Rejected: it mixes
  delivered content with its meaning, and the buyer could not bound or display
  the two separately.
- A separate reasoning bound. Rejected: one joint bound keeps the buyer's memory
  and the billing bounds the same as today.

## Consequences

- An `off` quote is byte-compatible with every existing buyer, because it never
  carries the new event or key.
- A buyer that predates this record fails a non-`off` stream closed, because it
  does not know the `reasoning` event. A seller therefore offers a non-`off`
  level only when the operator configures one, and the buyer selects a level
  only when the seller offers it.
  [ADR 0056](0056-reasoning-levels-from-agents.md) says which lower level it
  uses when none does.
- Billing that counts delivered reasoning is a separate change, the third part
  of the umbrella issue, recorded in
  [ADR 0028](0028-bill-streamed-reasoning-as-declared-output.md). Release order
  matters: no declared offer may be configured with a non-`off` level before
  that billing change is released.
- Until the buyer surfaces reasoning (the buyer part of the umbrella issue), the
  product buyer refuses a non-`off` level before it pays
  (`checkPaidSellerRequest`), and the stream client refuses a `reasoning` frame
  with `PAID_EXECUTION_UNSUPPORTED` instead of dropping it. The OpenAI and
  Anthropic adapters drop reasoning a provider sends at level `off`, and the
  Ollama adapter fails the answer; if an engine still delivers reasoning, the
  seller refuses it on an `off` quote with `PAID_EXECUTION_ENGINE_UNAVAILABLE`.

## References

- [Protocol specification, reasoning output on session/4](../../packages/protocol/SPEC.md#reasoning-output-on-session4)
- [ADR 0001: Expose only verified model reasoning modes](0001-model-reasoning-support.md)
- [ADR 0019: Hosted thinking off by opt-in](0019-hosted-thinking-off-opt-in.md)
