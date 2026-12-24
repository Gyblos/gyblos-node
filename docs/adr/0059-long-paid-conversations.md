# ADR 0059: Paid conversations of up to 1 MiB

- Status: Proposed
- Date: 2026-12-24
- Owners: Gyblos maintainers

## Context

A paid conversation was limited to 256 KiB, tools included. The endpoint
announced the context of the model, up to 262,144 tokens, which is about four
times what 256 KiB of text holds. A coding agent trusts the announced number,
does not compact in time, and has its request refused.

The buyer also set aside one token for every byte of the question when the
provider reports the usage. A long conversation then took a large part of a
deposit while it was being answered, although its charge was much lower.

## Decision

- **Limit.** A paid question may carry 1 MiB of conversation and tools, and its
  request up to 2 MiB of JSON. Free sellers and welcome credit keep 256 KiB.
- **Asking.** The quote request for a conversation above 256 KiB carries
  `longInput: true`. A seller of an earlier release refuses the unknown field
  before any payment. A conversation cannot be shortened like an answer, so the
  buyer goes to another seller. It does not count a failure and does not ask
  again for ten minutes. If no seller is left, the client gets the full-context
  error that makes an agent compact.
- **Pieces.** A request is written and read in pieces of 256 KiB, each with its
  own receive time. The bytes of a request do not change.
- **Announced context.** The endpoint announces the smaller of the model's
  context and what a request can carry at five bytes per token: 209,715 tokens
  when only paid sellers offer the model, 52,428 when a free seller does too.
- **Amount set aside.** When the provider reports the usage, the input is
  estimated from its text: words, digits, symbols and line breaks, plus a margin
  of a quarter. The estimate is never below one token for every four bytes nor
  above one for every byte. The amount set aside is still the most the question
  can be charged.

## Alternatives

- **Announcing 256 KiB as tokens and changing nothing else.** Agents would
  compact at about 52,000 tokens with models that hold five times more.
- **A larger limit.** 1 MiB holds the context of the models on sale today, and
  each request in progress keeps its conversation in memory on both sides.
- **Loading the tokenizer of every model in the buyer.** Models whose provider
  reports the usage often have no public tokenizer.

## Consequences

- With prices of 0.29 and 1.45 USDC per million tokens and answers of 600
  tokens, a deposit of 1 USDC covers about 52 steps of 256 KiB, 28 of 512 KiB
  and 14 of 1 MiB. Before, 256 KiB gave 50 steps. Every step pays for the whole
  conversation again.
- More questions fit in one deposit at once: 30 instead of 11 at 256 KiB.
- Eight requests of 1 MiB at once add about 270 MiB of memory at the peak.
- Text of about six bytes per token, such as Chinese or Russian alone, can pass
  1 MiB before the announced context and is refused as too long.
