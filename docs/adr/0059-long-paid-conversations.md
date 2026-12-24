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

A paid question may be four times longer, and the buyer says so in its quote
request so that sellers of earlier releases keep working.

- **Limit.** A paid question may carry 1 MiB of conversation and tools, and its
  request up to 2 MiB of JSON. Free sellers and welcome credit keep 256 KiB.
- **Asking.** The quote request for a conversation above 256 KiB carries
  `longInput: true`. A seller of an earlier release refuses the unknown field
  before any payment. A conversation cannot be shortened like an answer, so the
  buyer goes to another seller. It does not count a failure and does not ask
  again for ten minutes. If no seller is left, the client gets the full-context
  error that makes an agent compact.
- **Pieces.** A request is written and read in pieces of 64 KiB, and the time to
  receive it grows with what has arrived: 5 seconds for the first piece, then
  one second for every 60,000 bytes, 40 seconds at most. The bytes of a request
  do not change.
- **Announced context.** The endpoint announces the smaller of the model's
  context and what a request can carry at five bytes per token: 209,715 tokens
  when only paid sellers offer the model, 52,428 when a free seller does too.
- **Amount set aside.** When the provider reports the usage, the input is
  estimated from its text instead of counting every byte as a token. The text is
  split into pieces that the public tokenizers of Qwen, DeepSeek, GLM, gpt-oss,
  Mistral and Llama share, plus digits, symbols and line breaks. The estimate is
  never below one token for every four bytes nor above one for every byte and 64
  for every message. The amount set aside is still the most the question can be
  charged.
- **Same estimate on both sides.** The seller makes the same estimate from the
  text it received, and refuses the question before calling its engine when the
  signed maximum does not cover it. The buyer signs for that estimate, so it
  does not meet the refusal.

## Alternatives

- **Announcing 256 KiB as tokens and changing nothing else.** Agents would
  compact at about 52,000 tokens with models that hold five times more.
- **A larger limit.** 1 MiB holds the context of the models on sale today, and
  each request in progress keeps its conversation in memory on both sides.
- **Loading the tokenizer of every model in the buyer.** Models whose provider
  reports the usage often have no public tokenizer.

## Consequences

- With prices of 0.29 and 1.45 USDC per million tokens and answers of 600
  tokens, a deposit of 1 USDC covers about 48 steps of 256 KiB, 24 of 512 KiB
  and 11 of 1 MiB when the conversation is source code, and 61, 31 and 15 when
  it is English text. With one token for every byte it would cover 46, 22 and 9,
  and 57, 27 and 12. Every step pays for the whole conversation again.
- Eight requests of 1 MiB at once add about 270 MiB of memory at the peak.
- A question that went to a free seller first moves to a paid one only when
  `allow_higher_price_fallback` allows it, as before.
- Text of about six bytes per token, such as Chinese or Russian alone, can pass
  1 MiB before the announced context and is refused as too long.
