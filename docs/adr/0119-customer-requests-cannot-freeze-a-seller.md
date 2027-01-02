# ADR 0119: A customer's request cannot freeze an HTTPS seller

- Status: Proposed
- Date: 2027-01-02
- Owners: Gyblos maintainers
- Amends: [ADR 0099](0099-managed-gateway-credit-and-shared-channels.md), for
  how a merchant seller closes a line after its engine ran

## Context

A merchant seller left a line unresolved whenever it could not accept its
engine's answer. The line can then never have a receipt, so
[ADR 0050](0050-payment-in-doubt-blocks-one-seller.md) blocks the seller for
every customer. Some of those answers follow from valid request options. A low
`max_tokens` cuts a tool call, an unsupported schema makes the engine answer
`400`, and a long prompt exceeds the priced input. One customer could stop a
seller at almost no cost.

## Decision

The seller closes a line when its own evidence is enough to price it:

- An answer with coherent final usage is charged for that usage. Tool calls that
  are cut, invalid or not allowed by the request are left out. The finish reason
  becomes `length` if the answer was cut and `stop` otherwise.
- Input over `maxInputTokens` is charged and reported as `maxInputTokens`, the
  most the customer agreed to pay for. Output over the requested limit is capped
  the same way. The seller sends that limit to its engine as `max_tokens`, which
  more servers honor than `max_completion_tokens`. OpenAI's own host gets
  `max_completion_tokens`.
- An engine refusal with `400`, `413`, `422` or `429` is released without
  charge. This includes an error with one of those codes as the first event of a
  stream. The customer received nothing, so only the seller's own compute can be
  lost.
- Broken Unicode in the text is replaced with U+FFFD.

Everything else stays in doubt: a lost connection, missing or incoherent usage,
a different model, visible text reported as zero output, an error after output
started, another error status or a timeout.

A native paid stream that fails is checked again within seconds, like a
cancelled one, so its seller reopens as soon as its receipt or release exists.

## Consequences

A customer can pay for an answer whose tool calls were unusable, as with a
provider's own API. A seller can lose the cost of a prompt over its limit, so it
should configure its engine to refuse one. An engine that answers invalid input
with a `5xx` code, or that cannot finish its longest answer before the deadline,
can still freeze its seller. Operators must size `maxOutputTokens` for that.
Wire formats, journals and signed bytes do not change.
