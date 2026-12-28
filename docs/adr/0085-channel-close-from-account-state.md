# ADR 0085: The final channel account decides a close and its amounts

- Status: Accepted
- Date: 2026-12-25
- Owners: Gyblos maintainers
- Supersedes: [ADR 0066](0066-long-channel-history.md)
- Amends: [ADR 0030](0030-channel-reconciliation.md), which required every write
  to exclude later funding from the history and to prove the opening again,
  [ADR 0065](0065-recharge-an-open-channel.md), which read the charge from the
  transaction that empties the channel, and
  [ADR 0032](0032-gyblos-rpc-proxy.md), for when an account state counts as
  evidence. The transactions that prove a settlement still never come from the
  proxy.
- Amended by: [ADR 0086](0086-release-openings-that-never-landed.md), for when a
  seller gives up an opening that was sent, and
  [ADR 0087](0087-one-buyer-identity-per-channel.md), for channels that more
  than one stored session names.

## Context

A channel's address and token account are public. Its history can hold
transactions neither side sent, its token account can receive tokens from
anyone, and its deposit can grow. Closing, withdrawing and recording a close
must not depend on any of that.

The program keeps the total it settled in the channel account. It pays in one
step, the distribution, and the account then says so. When the opening is more
than about ten minutes old, the program deletes the account in that same
transaction, so for most channels a missing account is the normal end. It never
deletes the account before it has paid everything out, and the address can never
be opened again.

## Decision

One rule serves both sides and every reader: close, withdrawal, reconciliation,
balances, the channel list, API keys and the seller's places.

- **The account holds funds** (any state but distributed): the channel is not
  closed, whatever its history says. The seller closes and the buyer withdraws
  without reading the history first.
- **The account is distributed**: the channel is closed. The charge is the total
  the account settled and the refund is its deposit, recharges included, less
  that charge. Tokens left or received in its token account are ignored. The
  refund is recorded only when the transaction that paid it was read, because
  the program pays its own treasury when the buyer has no token account. While
  that transaction cannot be read, the buyer tries again for 50 slots, about
  twenty seconds, counted from its first attempt whatever other transactions
  name the channel. It then records the charge with an unknown refund and does
  not look again: a question or a close is waiting for this record, and the
  charge is already exact. A read that fails proves nothing, so a check with one
  does not end that wait before the ten minutes used when the account is gone.
  Without that end, a provider that never serves the transaction would keep the
  channel's place taken forever. The seller records the close at once, with an
  unknown refund, and frees the place. A transaction that returned another
  amount leaves the close unverified. One that returned nothing although a
  refund was due makes the refund unknown, or lost when it proves the loss: the
  whole deposit left the channel, nothing reached the buyer, the buyer had no
  token account when it ended, and the account shows no earlier withdrawal by
  the buyer.
- **The account is gone**: this counts only in a finalized read that is at least
  as recent as the current finalized slot, after the program can no longer keep
  the account, and for a channel known to have been open: it has an accepted
  charge or its opening is proven. A failed or older read never counts. The
  amounts come from the transfers out of the channel's token account in the
  distribution, read from the instructions the program ran.
- **The account is gone and no distribution can be found**: each check reads a
  bounded number of transactions, from the newest back, and saves how far it
  got, so the next one continues. When everything listed was read, or nothing
  more can be read, for about ten minutes, the channel is recorded as closed
  with an unknown refund. A read that shows the account with funds again starts
  the search and the ten minutes from zero. The buyer counts everything it
  signed as spent, and so do its API keys. The seller records a charge of zero,
  because it cannot prove one, and frees the place.

A channel is ours when every bound field matches and its deposit is at least the
agreed one. A smaller deposit is refused.

The buyer refuses a charge above the total it signed. A seller whose account
settled more than the total it holds signed records what the chain settled and
the refund that goes with it, whether the account is still there or gone. Such a
record owes no answer and frees its place like any other close.

A close is written only from the result that the observer itself returned for
that opening and those terms. A copy is refused.

### Collecting a channel settled above the signed total

The buyer can settle more than the seller holds signed, and the program then
refuses the seller's lower voucher. When the finalized account shows the signed
total or more already settled, the seller reads the amount again through the
connection that sends its transactions. If both agree, it first saves that in
its journal and then closes without a voucher, with the SDK's cleanup pass.
Otherwise it closes with its voucher. It closes at once, also during the grace
period of a closing channel: the program lets the seller seal then, but the
SDK's pass waits, so the pass is given the account as open. The seller saves the
transaction's signature before sending it. Both readings use the same RPC URL,
so they rule out one bad answer, not a provider that repeats a false one: the
seller would then close without collecting.

### Finishing a channel no voucher can change

A sealed channel, and a closing one whose grace period is over, accept no more
vouchers: what they settled is final. The buyer may leave them there, and the
seller must not wait for it. The seller reads the account again through the
connection that sends its transactions, saves the settled total, and sends the
distribution, with the seal first when nobody sealed. This is the same SDK
cleanup pass, told never to close an open channel, so a wrong first reading
cannot give up a voucher.

Only the chain knows when a grace period is over: the seller's clock can run
fast. While a channel is closing and the seller holds more signed than was
settled, it always sends its voucher first, and the SDK is given a grace period
that has just started, so it does not refuse by its own clock. The seller
finishes without the voucher only after that attempt failed and its clock says
the period is over. The program refuses a seal before the period really ends, so
a fast clock can delay the close but not lose what was signed. Each attempt uses
its own SDK object, because the SDK refuses to repeat an attempt for two minutes
even when nothing was sent, and the period could end in between. The saved
signature still prevents a second transaction for the same total.

The program pays its own treasury when the buyer has no usable token account.
The seller distributes anyway. Leaving the refund in the channel would keep the
seller's rent there until somebody distributes it, and a buyer could withdraw
its deposit without distributing and repeat that with the same money until the
seller cannot pay for new channels. The seller does not create the account
either: the buyer could close it afterwards and keep the rent. A buyer that
returns to a channel checks the account and creates it again with its own SOL.
That is best effort: without SOL, or with the buyer away, the refund is lost,
and the buyer's record says so when the closing transaction proves it.

## Unchanged

- The proof that an opening never landed still refuses any successful
  transaction it cannot explain.
- The signed totals, the pending transaction journal, the grace period and the
  wire format.

## Consequences

- Tokens sent to a channel and transactions that name it change no amount and
  stop no close or withdrawal. They can delay the buyer's record of the refund
  or leave the refund unknown: the history is read from the newest transaction
  back. The position is saved, so newer ones are not read again.
- A journal that an earlier release left closing is completed by the first check
  after the update. The saved scan position has a new version, because an
  earlier one could pass over the distribution without recognizing it.
- A seller that lost an earlier payout or was not paid records what the account
  says and frees its place, instead of keeping the channel as closing.
- Once the account is gone, a buyer that did not send the close can record a
  charge smaller by the extra deposit when the channel had both a larger deposit
  and an earlier payout. The recorded refund is the real one.
- Once the account is gone, nothing shows whether the buyer had already
  withdrawn its refund. If somebody then sent the channel at least the whole
  deposit in tokens and the buyer had no token account when it ended, the buyer
  records as lost a refund that it already has.
- A provider that lies about a finalized account can make a side record a close
  that did not happen. The rule trusts it as withdrawing and paying already do.
- A seller drops the highest slot it has seen when no reading passed it for the
  stale bound, so one false height stops new work for about that long and not
  until a restart.
- The rule depends on the program paying before it deletes. The program can be
  upgraded, so a new version must be checked for that.
