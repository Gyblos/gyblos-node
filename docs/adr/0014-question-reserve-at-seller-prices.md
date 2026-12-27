# ADR 0014: Reserve the most a question can cost at the seller's prices

- Status: Accepted
- Date: 2026-12-16
- Amended by: [ADR 0059](0059-reasoning-levels-from-agents.md), for requests
  with reasoning
- Owners: Gyblos maintainers
- Amended by: [ADR 0071](0071-long-paid-conversations.md), for how the input is
  estimated when the provider reports the usage

## Context

A paid question reserved the configured maximum (1 USDC by default). A channel
with a 1 USDC deposit then covered one question, so every paid message replaced
it on chain.

## Decision

A paid question reserves the most it can cost: its input (counted, or an upper
bound where the tokenizer is not pinned) plus the output the paid path serves
(at most 4096 tokens when this was decided, 32,768 since
[ADR 0057](0057-long-paid-answers.md)), at the seller's listing prices, never
above the configured maximum. An input that cannot be counted in time keeps the
configured maximum. When a candidate needs the count, it is awaited before the
quote race starts, within a fixed bound. The picker and the desktop judge a
channel by the smallest such question, at the chosen listing's prices or at the
saved ceilings when no listing is known.

## Consequences

- The reservation is never below an honest bill: the seller charges at most the
  input the buyer counted or bounded, plus the served output, at the same
  prices, and refuses a charge above the reservation.
- A channel whose unspent deposit covers the next question serves it, so short
  questions share one channel.
- A question that needs more than the remaining deposit is handled by the
  when-exhausted setting.
- The desktop's ready state checks only the smallest question: a longer question
  may still need a new deposit or be refused at send time.
