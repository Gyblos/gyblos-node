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
- The charge is read from the transaction that empties the channel. If money
  left the channel before it, the close stays unverified, because that payout
  would be missing from the charge. Gyblos sellers never pay themselves before
  the close.
- A payout that empties an open channel looks like a close until the channel is
  recharged. The buyer can still withdraw the recharge. The journal then stays
  unverified, and one that had already recorded the close goes back to closing.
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

- This record is built in parts. The reading rules are in place, and sellers
  accept a recharge. No buyer sends one yet, so an exhausted channel is still
  replaced.
- A recharge travels on its own connection and does not wait for the answer in
  progress. The seller signs as fee payer, sends it, and counts the new total
  only after a finalized read of the channel shows it.
- The seller pays the network fee of each recharge, also when it fails on chain.
  It accepts one only on a channel with an accepted charge, one at a time, and
  within the limits above. It makes at most 16 attempts for a channel, counting
  the ones that are refused or fail. That bounds the fees, the size of the
  journal and the transactions that the seller adds to the channel's history.
- While a sent recharge can still land, the seller refuses a different one. Two
  recharges for the same total would leave a deposit that it cannot record. A
  seller whose RPC wrongly reports the first as expired can still accept both;
  the excess then returns with the close.
- A seller journal that recorded a recharge, also a failed one, is refused by
  releases that do not know the field, so a seller must not go back to one of
  them.
- Going back to a release without the reading rules is not safe after a
  recharge. That release cannot settle a recharged channel in its journal. When
  the pool already holds a refund larger than the initial deposit, it refuses
  the whole pool file, so paid use stops with every seller. The part that sends
  recharges must handle this.
- A channel recharged by other means keeps its last recorded deposit as its
  spending limit, and the excess returns when the channel closes.
- The part that sends recharges must refuse to recharge a channel whose journal
  is closed. It must also stop the review of a single charge from trusting a
  payout that a later recharge followed.
