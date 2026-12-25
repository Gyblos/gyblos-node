# ADR 0069: Use a dearer open channel when the wallet cannot open a cheaper one

- Status: Accepted
- Date: 2026-12-25
- Owners: Gyblos maintainers

## Context

A buyer puts its money in the channel of one seller. A later question can choose
a cheaper seller, and the wallet has nothing left for its deposit. The buyer
then looked for another open channel, but only at the price of the seller it had
just chosen. The channel with the money was dearer, so the question ended as
`INSUFFICIENT_WALLET_BALANCE` although a seller the person accepts could answer
it with money already deposited.

`allow_higher_price_fallback` is `false` by default: a replacement never costs
more than the first quote. That rule protects a person who could have had the
cheaper seller. Here the cheaper seller cannot be paid.

## Decision

When the wallet cannot fund the deposit of the chosen seller, the question may
use the open channel of a dearer seller. The same applies when the chosen seller
already has an open channel that cannot pay for the question and the wallet
cannot replace it. All of these hold:

- the price is within the person's own price ceilings, also when a busy seller
  had already lowered the limit of this question, and the quote passes the same
  checks as any other: the limit of the API key, the price guard and the maximum
  per request;
- of several open channels, one within the first price comes before a dearer
  one, and among equals the question uses the cheapest by input plus output
  price. A dearer channel that has less left than the most the question can cost
  is passed over;
- a seller that this buyer stopped for its bills, that did not deliver a paid
  answer, or whose payment is in doubt is never used for being open;
- a seller that the person fixed or chose is respected: the refusal stays, also
  with `allow_pinned_fallback`;
- if an open channel within the first price is only busy, the question waits up
  to 5 seconds for it before it pays the dearer price. With `on_busy = "reject"`
  it does not wait;
- if every open channel that can pay is with a busy seller, the question waits
  for its turn like any other;
- the higher limit is only for the seller with the open channel. If that seller
  does not take the question, the rest of the search goes back to the first
  price, so a dearer seller never receives a new deposit. This also holds after
  the question waited for that seller or its quote was renewed.

A recharge comes first: when the chosen seller has an open channel that already
paid for an answer and the wallet can recharge it, the question stays there at
its price. The dearer channel is used only when the wallet cannot recharge that
channel, or the recharge fails, and it cannot fund a replacement either. While a
recharge is in doubt, the question does not move to a dearer seller.

No deposit is made, the channel is not recharged for this question or after it,
and no channel is closed. The dearer channel is tried before the deposit of a
stopped seller is freed and before a free seller at `off`.

## Consequences

- A question can cost more than its first quote with
  `allow_higher_price_fallback = false`, only in this case and never above the
  person's ceilings.
- The buyer asks every seller with an open channel for a quote before it
  chooses, instead of stopping at the first one. This happens only when the
  wallet is short.
- Other refusals before sending (a spent channel, the continue limit or
  `max_channels`) keep the price of the first quote.
