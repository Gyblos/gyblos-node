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
and returns three numbers. It is pure and needs no tokenizer.

- `credible`: at least what each measured tokenizer counts in ordinary content.
  Use it to judge a declared count, with a small fixed allowance: a tokenizer
  can count a few more in an answer of a few words or in a short list.
- `ceiling`: also covers text that tokenizers split into more parts than usual,
  such as words joined without spaces. Use it to set money aside or to accept a
  question before running it.
- `likely`: nearer to the middle count, and never above `credible`. Use it to
  limit what one part of an answer costs when the count covers more than that
  part. `credible` leaves most room in prose and code and almost none in
  numbers, so `likely` takes off 0.8 of the distance between `credible` and one
  token per byte, down to one token for every four bytes. It is not a limit for
  an honest count.

Letters count by the word pieces that six public tokenizers share
(`word-pieces.ts`): Qwen, DeepSeek, Mistral, gpt-oss, Llama and GLM. Digits and
signs count one token each. Letters of other scripts have a rate for each
script, and a script without a rate counts one token per byte. None of them
passes the bytes of the text, or of its composed form (Unicode NFC) when that is
longer, because one of those tokenizers composes the text first.

## Consequences

- In 7,200 counts, the first 20,000 characters of 1,200 files of this repository
  with six tokenizers, none passes `credible`. Twice one token per four bytes
  falls short in 117 of them. None passes it either in names, dates and amounts
  of money written in about 100 languages; a list of language names in Uyghur,
  one per line, passes it by 6 percent.
- On average in TypeScript, Markdown and JSON files, `credible` is 1.6 to 1.9
  times the middle count. In tables of numbers, SVG, hexadecimal and base64 it
  is 1.2 to 1.6 times the middle count, and 1.0 to 1.3 times the highest.
- A model stuck in a loop can hold up to 2.4 times the usual tokens
  ("maybemaybe"). A piece of up to 32 characters repeated three times or more
  counts at the ceiling, also inside `credible`, when the whole loop has 16
  characters or more. The rest of the text does not. A loop of joined words with
  a longer piece can pass `credible`.
- Different words joined without spaces, such as lowercase hashtags, count 1.25
  tokens for each piece of the word.
- `ceiling` is 2 to 3 times the highest count in most code and prose. The search
  for text above it ended 3 percent over, with repeated capitalized words.
- `likely` can fall below the real count, by up to half in capitalized Cyrillic
  and Bengali. It can also pass it: usually by between half and nearly double in
  Russian, up to about three and a half times in Hebrew and three in text in
  capitals, and more in Burmese.
- A tokenizer released later may split text into more parts. Measure it before
  relying on these rates for its model.
- Both sides of a payment may depend on these values.
  `tests/text-tokens.test.ts` keeps them fixed, so a change is a deliberate one.
