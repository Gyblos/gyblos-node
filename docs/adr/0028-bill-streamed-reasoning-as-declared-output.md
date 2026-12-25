# ADR 0028: Bill streamed reasoning as declared output

- Status: Accepted
- Date: 2026-12-18
- Owners: Gyblos maintainers

## Context

[ADR 0023](0023-reasoning-delivered-output.md) delivers a non-`off` reasoning
level to the buyer as bounded output, and it leaves the billing of that output
to a later change. Until that change, a declared offer that streamed reasoning
counted only the visible answer. The bill is capped by the delivered bytes, so a
provider that bills its reasoning tokens made an honest seller look like it
overbilled (`DECLARED_USAGE_OVERBILLED`). The buyer then stopped choosing it.

## Decision

Streamed reasoning is delivered output, so a declared bill counts it inside the
same bounds as the answer.

- The declared delivered bytes are the UTF-8 bytes of the text, the tool calls
  and the streamed reasoning. The buyer's verification, the seller's bound and
  the meter's floor count the same bytes.
- A provider's reported reasoning token count
  (`completion_tokens_details.reasoning_tokens`) is kept on the usage as
  `reasoningTokens` only when it is a safe integer no larger than the completion
  tokens. Any other value is dropped, not billed.
- Declared verification refuses an input or output count outside its bounds, as
  before. The seller drops a `reasoningTokens` value that is negative, not an
  integer, or larger than the output tokens before verification, so it never
  fails a request; `verifyDeclaredUsage` keeps the same check for any count that
  reaches it. The bill stays at most the byte bound, at most the request's
  `maxTokens`, and at most `maxAtomic`.
- The declared overbill ratio is unchanged: a count above twice the estimate of
  the delivered output is still paid, and the buyer stops choosing that seller.
  [ADR 0062](0062-stop-an-overbilling-seller-for-an-hour.md) replaces this rule.
- A recounted offer is unchanged. It bills the tokenizer's count of the
  delivered output, and it refuses a non-`off` level before reservation.
- Receipts carry `reasoningTokens` as a count, or `null` when the provider does
  not report one. A receipt never carries reasoning text.

## Alternatives considered

- Bill the provider's reasoning token count alone. Rejected: the buyer cannot
  check a count that is not tied to bytes it receives, so the bill would not be
  verifiable.
- Bill reasoning on a separate line with its own bound. Rejected: it adds a
  second bound to the buyer's checks for the same delivered output.
- Raise the overbill ratio for reasoning. Rejected: the ratio guards every
  declared offer, and reasoning is not a reason to relax it.

## Consequences

- A declared seller that streams reasoning is paid for that output within the
  byte bound. Reasoning beyond the bound is not paid, so a reasoning-heavy
  answer with a short visible text can reach the bound first.
- The change lifts the restriction in ADR 0023 only once it is released. Until
  then no declared offer may be configured with a non-`off` level.
- Existing `off` bills were unchanged by this record: the charge used the same
  input and output tokens.
  [ADR 0062](0062-stop-an-overbilling-seller-for-an-hour.md) later left
  undelivered reasoning out of them, and out of the usage and the receipt. A
  provider's `reasoningTokens` can reach the seller's usage under `off`, but the
  paid and free wire carries only input and output tokens, so a buyer parses the
  same usage shape as before. The seller kept the count for its receipt.

## References

- [ADR 0023: Deliver model reasoning as bounded output on session/4](0023-reasoning-delivered-output.md)
- [ADR 0027: Per-offer reasoning levels](0027-per-offer-reasoning-levels.md)
- [Protocol specification, reasoning output on session/4](../../packages/protocol/SPEC.md#reasoning-output-on-session4)
- Issue #1405 (declared usage counted only the answer)
