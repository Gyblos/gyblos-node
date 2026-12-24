# ADR 0062: Stop an overbilling seller for an hour, not until a restart

- Status: Proposed
- Date: 2026-12-24
- Owners: Gyblos maintainers

## Context

For a model without a pinned tokenizer, the buyer pays the usage the seller
declares, within bounds, and compares the output count with the text it
received. A count above twice one token per four bytes stopped the seller for
paid requests until the buyer restarted. Numbers, SVG, hexadecimal and base64
hold between one and two bytes per token, so one honest answer with that content
passed the limit. A person with one seller for a model was then told that no
seller was available.

## Decision

- The buyer compares the declared output with the `credible` tokens of the
  delivered text ([ADR 0061](0061-count-tokens-by-kind-of-text.md)), plus 64
  tokens for the answer and for each tool call.
- An answer above that is paid, never past the signed maximum. From the first
  one, the buyer prefers another seller within the same price rules, and keeps
  using this one when there is no other or when the person picked it.
- The third one in 24 hours stops the seller for paid requests for one hour.
  When the hour ends, one more stops it for another hour while three remain
  within 24 hours.
- An input count above the conversation's byte ceiling cannot be honest. It is
  refused, not paid, and stops the seller for one hour the first time.
- Free offers stay available. The record lives in memory, for up to sixteen
  sellers.

## Consequences

- An honest seller is not stopped for the kind of content it writes. The counts
  of 1,200 files of this repository with six tokenizers marked 96 of 7,200
  before, and none now.
- A seller that inflates its counts is paid at most three such answers in 24
  hours by a person with no other seller, and then one for each hour.
- An inflated count below the credible one is not noticed. That is up to about
  1.9 times an honest count in code, 1.9 in English, 1.8 in Spanish, and between
  1.2 and 1.6 in numbers, SVG, hexadecimal and base64.
- Some scripts are split very differently by each tokenizer. There the limit
  favors the honest seller: a count can be about 3.2 times the middle one in
  Hindi, the same as before, 2.9 in Greek (2.3 before) and 2.6 in Hebrew (1.8
  before).
- A buyer from an earlier release keeps its own rule. A seller on an earlier
  release needs no change.

## Alternatives considered

- Raise the ratio over one token per four bytes. Dense content needs more than
  four times, which leaves nothing to notice in prose.
- Stop the seller at the first count above the limit. A new tokenizer or hidden
  tokens could then take away a person's only seller at once.
