# ADR 0071: Paid conversations of up to 1 MiB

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
  request up to 2 MiB of JSON. Free sellers and welcome credit keep 256 KiB. The
  JSON schema that a request asks its answer to follow counts as one more tool,
  on both sides.
- **Asking.** The quote request for a conversation above 256 KiB carries
  `longInput: true`. A seller of an earlier release refuses the unknown field
  before any payment. A conversation cannot be shortened like an answer, so the
  buyer goes to another seller. It does not count a failure and does not ask
  again for ten minutes. A seller that can read the conversation but is busy is
  reported as busy, never as a full context. A free seller cannot read it, so a
  busy one is not waited for. If no seller is left, the client gets the
  full-context error that makes an agent compact.
- **Pieces.** A request is written and read in pieces of 64 KiB, and the time to
  receive it grows with what has arrived: 5 seconds for the first piece, then
  one second for every 60,000 bytes, 40 seconds at most. Only a buyer with an
  open channel gets the longer time; any other request keeps 5 seconds in all.
  The bytes of a request do not change.
- **Announced context.** The endpoint announces the smaller of the model's
  context and what a request can carry at five bytes per token: 209,715 tokens
  when only paid sellers offer the model, 52,428 when a free seller does too.
- **Amount set aside.** When the provider reports the usage, the buyer sets
  aside the `ceiling` of the text
  ([ADR 0061](0061-count-tokens-by-kind-of-text.md)) instead of one token for
  every byte, plus 1,536 tokens for what the provider may add around the
  conversation. It is never above one token for every byte and 64 for every
  message, so a short question sets aside the same as before. The amount set
  aside is still the most the question can be charged.
- **Same count on both sides.** The seller counts the text it received and
  refuses the question before calling its engine when the signed maximum does
  not cover it. Above 256 KiB it asks for the same `ceiling`. Up to 256 KiB it
  asks for one token for every four bytes or half of `credible`, whichever is
  higher, so a person with a low limit for each answer can keep asking about
  code and prose. A buyer of this version makes the same check before opening a
  channel.
- **Counting in turns.** Counting 1 MiB takes between 0.2 and 0.8 seconds on a
  laptop and longer on a small server. Before a question is sent, both sides
  count in short steps and let other work run every 10 milliseconds, also inside
  one very long word and while they search for repeated text. The count that
  checks the bill after the answer still runs without a pause. The totals do not
  change.
- **Counting a text once.** Before a question is sent, both sides remember the
  count of every text of 1,024 letters or more, so a new step of a conversation
  counts only what it adds. They keep a SHA-256 of the text and its length with
  the resulting numbers, in memory only, and never the text. The count depends
  on the text alone, not on the model or its tokenizer, and is the same with and
  without this memory. A seller keeps a separate memory for each buyer, with
  2,048 texts at most, so one buyer never uses the counts of another and, alone,
  never replaces them. It remembers the last 64 buyers.
- **Text far past the context.** When a question is counted with the model's own
  tokenizer, more than eight bytes for every token of the context is refused as
  too long without counting it.

## Alternatives

- **Announcing 256 KiB as tokens and changing nothing else.** Agents would
  compact at about 52,000 tokens with models that hold five times more.
- **A larger limit.** 1 MiB holds the context of the models on sale today, and
  each request in progress keeps its conversation in memory on both sides.
- **Loading the tokenizer of every model in the buyer.** Models whose provider
  reports the usage often have no public tokenizer.

## Consequences

- With prices of 0.29 and 1.45 USDC per million tokens and answers of 600
  tokens, a deposit of 1 USDC covers about 45 steps of 256 KiB, 22 of 512 KiB
  and 10 of 1 MiB when the conversation is source code, and 57, 29 and 14 when
  it is English text. With one token for every byte it would cover 44, 21 and 9,
  and 55, 26 and 11. Every step pays for the whole conversation again.
- Above 256 KiB the amount set aside is about 2.4 times what source code really
  costs. A person whose limit for each answer is lower than that amount is
  refused before a channel opens, even when the charge would fit. With the
  prices above, 512 KiB of source code needs a limit of about 0.11 USDC and is
  charged about 0.04; 768 KiB needs about 0.16 and is charged about 0.06. This
  is the price of a seller that is not left with an input it cannot charge, and
  it is accepted for now.
- A buyer of an earlier release sets aside one token for every four bytes when
  its limit for each answer is low. An updated seller can refuse such a question
  when it is dense, such as a table of numbers, after it was sent. Nothing is
  charged, and the amount returns when the buyer checks the channel.
- A table of numbers holds about one token per byte. A question of up to 256 KiB
  with a low limit can be answered for half of what its input costs.
- The count is a rule between versions. Raising it makes updated sellers refuse
  questions of earlier buyers, so it needs a compatibility step; the tests keep
  its values fixed.
- Eight requests of 1 MiB at once add about 270 MiB of memory at the peak.
- A question that went to a free seller first moves to a paid one only when
  `allow_higher_price_fallback` allows it, as before.
- Text of about six bytes per token, such as Chinese or Russian alone, can pass
  1 MiB before the announced context and is refused as too long.
