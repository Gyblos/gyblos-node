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
- The declared input is checked against the text that was sent: the `credible`
  tokens of the messages, the tool calls with their ids, and the tool
  definitions, plus what a chat template adds. That is 1,536 tokens for the
  conversation, 16 for each message, 32 for each tool call, 6 for each argument
  of a call and 64 for each tool. The name of a called tool counts twice,
  because some templates repeat it. Some engines write tool calls, tool results
  and tool definitions as JSON with the signs `< > & '` and the letters outside
  ASCII escaped, so each of those adds 6 more. An answer with the input, the
  output or both above their limit is reported once.
- A small excess in the input makes the buyer prefer another seller for 24
  hours, and does not count for the stop. A larger one, or any excess in the
  output, counts. A chat sends the whole conversation again with each question,
  so its input is counted again each time: if a template adds a little more than
  the margin, one wrong mark repeats in every question and would stop an honest
  seller within a few of them.
- The seller cuts the input it bills to the same limit, so a provider that adds
  hidden text to the prompt does not make a seller with this release look
  inflated. It is not paid for what goes above the limit.
- The seller leaves out of the bill the output it did not deliver. A model can
  keep thinking with reasoning off, and the seller drops that text, but the
  provider counts it. The seller subtracts the reasoning tokens the provider
  reports when it delivered no reasoning, and never bills more output than the
  limit the buyer uses, at any level. When a tool call was cut, it subtracts
  them before it works out the share of the text. It does not subtract them when
  the provider's total shows that they are outside its output count. Without
  this, three answers of such a model stopped an honest seller for an hour.
  Reasoning that is delivered is still billed. A model that does not think is
  billed the count its provider reports, as before.
- When an answer stops before the provider reports a count, the seller bills an
  estimate learned from its earlier answers. It never bills more than the
  `credible` tokens of that text, so the buyer does not count it as inflated.
- An answer above the limit is paid, never past the signed maximum. From the
  first one, the buyer prefers another seller within the same price rules, and
  never at a lower reasoning level
  ([ADR 0059](0059-reasoning-levels-from-agents.md)), and keeps using this one
  when there is no other or when the person picked it. If the other seller fails
  before the question is sent, the question can come back to this one: the price
  limit stays at the price of this first choice. A buyer set to wait for a busy
  seller, or to refuse, does not move, so it keeps this seller until the stop.
- The third one that counts in 24 hours stops the seller for paid requests for
  one hour. When the hour ends, one more stops it for another hour while three
  remain within 24 hours.
- An input count above the conversation's byte ceiling cannot be honest. It is
  refused, not paid, and stops the seller for one hour the first time. It also
  counts among the three.
- Free offers stay available. The record lives in memory, for up to sixteen
  sellers.

## Consequences

- An honest seller is not stopped for the kind of content it writes. The counts
  of 1,200 files of this repository with six tokenizers marked 96 of 7,200
  before, and none now.
- The template margins come from more than 30 pairs of chat template and
  tokenizer, applied to 161 conversations: requests of four coding agents, and
  long conversations with code, tables, dense data and several languages, with
  JSON escaped and not. They were also applied to chats that grow question by
  question. No honest count was above the limit, so this limit cut none. The
  largest part is the fixed text that some templates add when the request has no
  system message, such as the one published for Devstral. The margin for each
  message also covers a model whose tokenizer splits the marks around a message
  as plain text.
- The input is not refused when it is above this limit, only when it is above
  the byte ceiling. The buyer can sign only for the whole bill, so refusing
  would leave an honest seller with an unknown template unpaid for the whole
  answer.
- A seller that inflates its counts is paid three such answers in 24 hours by a
  person with no other seller, and then one for each hour. Questions already on
  their way when it stops are paid too, and a restart forgets the record. A
  small excess in the input is paid each time, never past the signed maximum:
  the buyer only prefers another seller.
- An inflated output count below the credible one is not noticed. On average
  that is 1.9 times the middle count of six tokenizers in code, 1.9 in English,
  1.8 in Spanish, and between 1.2 and 1.6 in tables of numbers, SVG, hexadecimal
  and base64. One file can go higher: 3.4 times in the most extreme of 981
  TypeScript files.
- Some languages are split very differently by each tokenizer. These figures
  come from twelve tokenizers. There the limit favors the honest seller, and a
  count can pass the middle one by more. With the earlier rule in parentheses:
  Hindi 3.2 (3.2), Greek 2.9 (2.3), Vietnamese 2.8 (2.3), Hebrew 2.8 (1.8),
  Russian 2.7 (2.9), Arabic 2.7 (2.4), Ukrainian 2.5 (2.4) and Thai 2.5 (2.9).
- A clock set back never makes a stop longer. It can end one early.
- The seller pays its provider for thinking that it cannot bill. It learns it
  from `gyblos logs`, not from the bill.
- When a provider does not report which tokens were reasoning, the hidden ones
  that fit below the limit are still billed. The same happens when an answer
  stops before its final count.
- A provider that reports reasoning outside its output count, with a total that
  does not show it, makes the seller bill less than it delivered.
- A buyer from an earlier release keeps its own rule. A seller on an earlier
  release bills up to the byte ceiling. If its provider adds a lot of hidden
  text to each prompt, or its model thinks with reasoning off, its answers can
  be marked until it updates.

## Alternatives considered

- Raise the ratio over one token per four bytes. Dense content needs more than
  four times, which leaves nothing to notice in prose.
- Stop the seller at the first count above the limit. A new tokenizer or hidden
  tokens could then take away a person's only seller at once.
- Count every excess in the input for the stop. A template with a little more
  text than the ones measured would then cost an honest seller an hour in one
  ordinary chat.
