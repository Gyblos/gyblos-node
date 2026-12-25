# ADR 0065: Recharge an open channel instead of replacing it

- Status: Accepted
- Date: 2026-12-25
- Owners: Gyblos maintainers

## Context

A question that finds its channel almost spent closes the channel, waits until
the close is final, opens another one and waits for that deposit too. The
payment channel program has a `topUp` instruction that raises the deposit of an
open channel. Only the channel's payer can sign it.

Gyblos did not accept such a channel. It required the deposit on chain to equal
the deposit in the signed opening terms, so a recharged channel could not be
verified, closed in the journal or withdrawn, although the chain had paid it
correctly.

## Decision

- An open channel can be recharged without closing it. The signed opening terms
  never change; the initial deposit stays in them.
- Gyblos learns to read a recharged channel before it can make one. A channel is
  accepted when its deposit on chain is the initial deposit or more. Less is
  refused as before. The excess is the buyer's own money and returns to the
  buyer's wallet on close.
- What was spent is the settled charge. It is no longer the deposit minus the
  refund, because the deposit can grow.
- The limits on the charge do not change: a settlement above the buyer's signed
  total is refused.
- The limit of 1 USDC applies to the unspent amount of the channel. A channel
  receives at most 5 USDC in its life.
- Recharging is automatic only with `when_exhausted = "continue"`, with one
  recharge in flight, and never while a payment is in doubt.
- A recharge in doubt does not block the seller. The channel continues with its
  confirmed balance, and the pending amount counts as committed money.
- The recharge is an optional message of the current session protocol. The buyer
  sends it only to a seller that accepts it.

## Consequences

- This record is built in parts. The reading rules are in place. No release
  sends or accepts a recharge yet, so an exhausted channel is still replaced.
- A release without the reading rules cannot settle a recharged channel in its
  journal. The part that sends recharges must handle a buyer that goes back to
  such a release.
- Until recharges are recorded in the journal, a channel recharged by other
  means keeps the initial deposit as its spending limit, and the excess returns
  when the channel closes.
