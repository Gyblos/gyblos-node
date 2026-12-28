# ADR 0065: Recharge an open channel instead of replacing it

- Status: Accepted
- Date: 2026-12-25
- Owners: Gyblos maintainers
- Amended by: [ADR 0085](0085-channel-close-from-account-state.md), for how the
  charge and an earlier payout are read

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
- The charge is the total settled in the channel account, so a payout before the
  close is part of it. A payout that empties an open channel is not a close, and
  the buyer can still withdraw a later recharge. A journal in which an earlier
  release recorded such a payout as the close goes back to closing.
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

- With automatic continuation, the buyer recharges in the background after an
  answer that leaves less than the last question could cost. A question that
  does not fit waits up to 60 seconds for a recharge. When the seller does not
  support it, refuses it or does not answer, or the wallet or the limits do not
  cover it, the channel is replaced as before. The time limit of the question
  starts again when the wait ends, and a seller releases a settled channel
  without waiting for a recharge it did not finish. Otherwise the wait and the
  seller's delay would leave no time to replace the channel.
- A recharge brings the unspent amount back to the configured deposit, never
  above it. The background one is at least a quarter of that deposit and never
  less than 0.01 USDC, so small ones do not add fees.
- The buyer connects first, so nothing is signed for a seller without the
  protocol. It writes the signed recharge to its journal before it sends it. The
  new total counts after the buyer's own finalized read of the channel, always
  from the public RPC ([ADR 0032](0032-gyblos-rpc-proxy.md)), and after the
  seller acknowledged it. A buyer that counted it without the seller would send
  questions that the seller refuses. What the buyer shows as deposit and as
  money that returns counts it from the finalized read, because the wallet has
  already paid it. The recharge is dropped only when a finalized read shows the
  old deposit after the transaction expired. Any other deposit stops further
  recharges of that channel.
- After a restart, or a lost reply, the buyer sends the same signed transaction
  again and never a second one, so the seller also records a recharge that
  landed.
- A recharge travels on its own connection and does not wait for the answer in
  progress. The buyer connects once to check that the seller accepts recharges,
  and again when the recharge is signed, because the seller closes a recharge
  connection that stays idle for 5 seconds. It accepts one only from a buyer
  that has an open channel with it, and the connection takes no place in its
  pool. The seller signs as fee payer, sends it, and counts the new total only
  after a finalized read of the channel shows it.
- The seller pays the network fee of each recharge, also when it fails on chain.
  It accepts one only on a channel with an accepted charge, one at a time, and
  within the limits above. It makes at most 16 attempts for a channel, counting
  the ones that are refused or fail. That bounds the fees, the size of the
  journal and the transactions that the seller adds to the channel's history.
- While a sent recharge can still land, the seller refuses a different one. Two
  recharges for the same total would leave a deposit that it cannot record. A
  seller whose RPC wrongly reports the first as expired can still accept both;
  the excess then returns with the close. A recharge already recorded in the
  deposit never holds back the next one, also when the seller stopped before it
  cleaned its journal. The only wait is while the same seller process is still
  finishing the request that sent it.
- A seller journal that recorded a recharge, also a failed one, is refused by
  releases that do not know the field, so a seller must not go back to one of
  them.
- Going back to a release without the reading rules is not safe after a
  recharge. That release cannot settle a recharged channel in its journal. When
  the pool already holds a refund larger than the initial deposit, it refuses
  the whole pool file, so paid use stops with every seller. No money is lost:
  the newer release reads the same files again. Do not go back to a buyer
  release without these rules after a recharge.
- A channel recharged by other means keeps its last recorded deposit as its
  spending limit, and the excess returns when the channel closes.
- The buyer does not recharge a channel whose journal is closing or closed. The
  review of a single charge does not trust a payout of a recharged channel; it
  waits until the journal records the close. The buyer records that close by
  itself, also when an API key waits for its last answer, so neither the key nor
  the seller needs another question.
- The limit of questions of a channel includes the ones that its journal folded
  ([ADR 0067](0067-keep-a-journal-small.md)). A journal that is about to fold
  does not stop a recharge, and a signed recharge stays in the journal when it
  folds.
