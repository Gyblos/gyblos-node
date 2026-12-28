# ADR 0087: A channel belongs to the buyer identity whose deposit opened it

- Status: Accepted
- Date: 2026-12-22
- Owners: Gyblos maintainers
- Amends: [ADR 0085](0085-channel-close-from-account-state.md) and
  [ADR 0086](0086-release-openings-that-never-landed.md), for channels that more
  than one stored session names.

## Context

The seller stores one session per buyer identity. A channel address does not
contain that identity: it comes from the wallet, the seller's fee payer, the
mint, a salt and a slot. One wallet can therefore sign, for the same address, a
deposit for each of several identities. Only one of them can open the channel,
because each deposit carries a memo with a digest of its own terms.

Nothing stopped two stored sessions from naming one channel. A session whose
deposit never landed closed the channel at its own signed total, usually zero,
although another session had served and signed answers on it. The same can
happen between two sellers of one owner that share the fee payer.

## Decision

- A seller stores an opening only if no other session in its index names that
  channel. The check and the write happen under the lock of the index, so two
  openings at once leave one. The refused session frees its place and sends
  nothing.
- A session owns a channel only when its own deposit is proven to have opened
  it. The proof is a successful transaction with the exact message of that
  deposit, found in the history of the channel or by the signature the seller
  stored before it sent the deposit. The stored signature is what keeps other
  transactions that name the address from hiding the proof. If the network
  cannot tell, the opening is not accepted.
- A session without a signed total never closes a channel that it does not own,
  in any state: opening, open or closing. After a restart, an unused open
  session proves this once, at its first question or close. This is the rule
  that also holds between two sellers, which share no index.
- An opening that is not proven stays in the opening state at its expiry instead
  of moving to closing. A session that an older seller already moved to closing
  follows the same rule.
- An opening is released, as in ADR 0086, when its deposit can no longer land
  and the complete history of the channel shows the deposit of another opening
  and not its own, in two checks at later banks. Before it releases, the seller
  also looks up its own deposit by the stored signature, because a list can miss
  a transaction. This adds a way to release. It never delays the release of an
  opening whose channel is absent. A session that does not know the signature of
  its own deposit cannot tell, and keeps its place.
- A session with a signed total also ends when its channel ended, whoever opened
  it, if the channel paid at least that total. The seller then records its own
  signed total as the charge. A session with a question but no signed total also
  ends, with no charge. A session that was never used is released instead, and
  its identity can open again. If the seller cannot read enough of the channel's
  history to tell, that session can end with no charge, and its identity opens
  again once the closed channel is gone from the chain.
- A close uses the highest voucher the seller holds for the channel. It reads
  the other sessions only for a channel that two sessions already named when the
  seller started, or when a session could not be read at that moment. A session
  it cannot read never stops the close of another one.
- When two stored sessions of one channel are both open or closing at the start
  of the seller, neither answers a new question. The channel closes at the
  highest total at the next check of the session that owns it, or of one that
  holds a signed total.
- A closing payload stored in a session may carry a higher voucher of the same
  channel than the session's own. The wire format does not change.

## Consequences

- A buyer identity keeps its channel after a restart of the seller, and after
  its complete folder moves to another computer, because the identity moves with
  it.
- A wallet used with a new identity opens a new channel. The channel of the old
  identity ends at its expiry or with the buyer's withdrawal.
- Sellers that share a fee payer are updated together.
- An opening that was interrupted, and whose own deposit cannot be proven, is
  not closed by the seller and keeps its place. It has no request. The buyer
  recovers that deposit with its own withdrawal, which also ends the session.
- An identity that holds a signed total on a channel it did not open cannot
  renew at that seller afterwards, because a renewal still proves its own
  deposit. Only sessions stored twice by an older version can be in that state.
- A seller host that starts with a damaged session still refuses to sell paid
  answers until that session is repaired, as before this decision.
