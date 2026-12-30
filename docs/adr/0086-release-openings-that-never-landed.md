# ADR 0086: Release a seller opening whose deposit never landed

- Status: Accepted
- Date: 2026-12-22
- Owners: Gyblos maintainers
- Amends: [ADR 0030](0030-channel-reconciliation.md) and
  [ADR 0085](0085-channel-close-from-account-state.md), for when a seller gives
  up an opening that was sent.
- Amended by: [ADR 0087](0087-one-buyer-identity-per-channel.md), for openings
  whose channel another deposit opened, and
  [ADR 0089](0089-places-without-a-deposit.md), for openings that were never
  sent.

## Context

A seller stores a buyer's opening before it sends the deposit. When the network
drops that deposit, nothing on chain ever ends the opening. The seller kept its
place for that buyer, answered every new opening from the buyer as busy, and
tried to close a channel that did not exist, also after a restart.

## Decision

- In each periodic check, the seller asks whether a sent, unused opening can
  still land. A buyer's request never triggers that read, so it costs the seller
  the same however often the buyer asks. If the read fails, the check still does
  its other work. An opening with a request, a charge or a settlement is never
  released.
- The deposit can no longer land in either of two cases. Its blockhash was valid
  in a finalized bank and is invalid in that bank or a later one. Or the
  finalized slot is past the opening window that the program enforces, about ten
  minutes after the slot in the opening.
- The seller also looks while its own send of the deposit is still running, so
  that it sees the blockhash while it is valid. It releases nothing until that
  send has ended.
- An invalid blockhash alone proves nothing: a node that is behind does not know
  a recent one, and a durable nonce is never a recent blockhash.
- The channel account must then be absent from finalized state in two checks, at
  the bank that proved the expiry or later, the second at a later bank than the
  first. A failed or older read releases nothing, and a check that finds the
  account starts again.
- A channel at that address whose rent this seller did not pay is not this
  deposit. The address does not include who pays the rent, so a buyer can open
  its own channel there; the seller's deposit needs the seller's signature as
  rent payer. An account that cannot be read as a channel keeps the place.
- The history of the channel's address never keeps a place while the channel is
  absent, unlike in the buyer's proof.
  [ADR 0087](0087-one-buyer-identity-per-channel.md) uses it only to release an
  opening whose channel another deposit opened. Anyone can name that address in
  a transaction of their own, so a history rule would let a stranger hold the
  place for good. If the deposit did land and the channel is already gone, it
  ended with nothing owed to this seller: the opening has no request.
- A released opening uses the existing released state: no channel, no place and
  no entry in the index. The same buyer can open again, and capacity is checked
  again.
- For ten minutes after making an opening that it proved never landed, a buyer
  does not wait for that seller to stop being busy. It uses another seller or
  answers busy, and marks the question as never sent. A buyer set to wait for a
  busy seller still waits.

## Consequences

- An opening is normally released within 30 seconds of its signature expiring
  and the seller's own send ending, about two minutes after it was signed.
- The valid blockhash is remembered in memory only. An opening stored before a
  restart, or whose blockhash was never seen valid, is released when its opening
  window has passed, about ten minutes after the slot in it.
- The stored formats and the wire format do not change.
