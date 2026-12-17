# ADR 0014: Reserve the most a question can cost at the seller's prices

- Status: Accepted
- Date: 2026-12-16
- Owners: Gyblos maintainers

## Context

A paid question reserved the configured maximum (1 USDC by default). A channel
with a 1 USDC deposit then covered one question, so every paid message replaced
it on chain.

## Decision

A paid question reserves the most it can cost: its input (counted, or an upper
bound where the tokenizer is not pinned) plus the output the paid path serves
(at most 4096 tokens), at the seller's listing prices, never above the
configured maximum. A request with reasoning, or an input that cannot be
counted, keeps the configured maximum. The picker and the desktop judge a
channel by the smallest such question, at the chosen listing's prices or at the
saved ceilings when no listing is known.

## Consequences

- The reservation is never below an honest bill: the seller charges at most the
  input the buyer counted or bounded, plus the served output, at the same
  prices, and refuses a charge above the reservation.
- A channel whose unspent deposit covers the next question serves it, so short
  questions share one channel.
- A question that needs more than the remaining deposit still replaces the
  channel under the configured setting.
