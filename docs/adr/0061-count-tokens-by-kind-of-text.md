# ADR 0061: Count tokens by kind of text

- Status: Proposed
- Date: 2026-12-24
- Owners: Gyblos maintainers

## Context

A model sold on declared usage has no pinned tokenizer, so a buyer and a seller
can only estimate how many tokens a text holds. One token for every four bytes
is right for English and wrong for other content. Tables of numbers, SVG paths,
hexadecimal, base64 and identifiers hold between one and two bytes per token,
and some scripts hold one.

## Decision

`textTokenBounds` in `packages/core/src/text-tokens.ts` counts by kind of text
and returns two numbers. It is pure and needs no tokenizer.

- `credible`: the most tokens that ordinary content of that kind holds in any of
  the tokenizers measured. Use it to judge a declared count.
- `ceiling`: also covers words joined without spaces, which tokenizers split
  into more parts. Use it to set money aside or to accept a question before
  running it.

Letters count by the word pieces that six public tokenizers share
(`word-pieces.ts`): Qwen, DeepSeek, Mistral, gpt-oss, Llama and GLM. Digits and
signs count one token each. Letters of other scripts have a rate for each
script, and a script without a rate counts one token per byte. Neither number
passes the bytes of the text.

## Consequences

- In 7,386 counts of files of this repository, none passes `credible`. Twice one
  token per four bytes falls short in 297 of them.
- `credible` is 1.5 to 1.7 times the highest count in code and prose, and
  between 1.0 and 1.4 times in numbers, SVG, hexadecimal and base64.
- Words joined without spaces can hold up to 2.4 times `credible`. A caller that
  cannot accept that uses `ceiling`.
- A tokenizer released later may split text into more parts. Measure it before
  relying on these rates for its model.
- Both sides of a payment may depend on these values.
  `tests/text-tokens.test.ts` keeps them fixed, so a change is a deliberate one.
