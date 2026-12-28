# ADR 0089: A place without a deposit is given back

- Status: Accepted
- Date: 2026-12-22
- Owners: Gyblos maintainers
- Extends: [ADR 0086](0086-release-openings-that-never-landed.md), to openings
  that the seller never sent.

## Context

A seller reserves a place for a buyer, on disk, before it stores the opening and
sends the deposit. The reservation holds nothing: no channel, no opening, no
voucher and no transaction. When the connection dropped at that moment, or the
terms expired during it, the reservation stayed. Nothing ended it, not a restart
and not the expiry of its terms, so it counted as a place for good.

## Decision

- An opening that ends without a stored deposit gives its place back at once,
  whatever ended it: an error, a dropped connection or expired terms. Asking for
  terms never leaves a place behind either.
- A reservation whose terms have expired holds no place, even if giving it back
  failed before.
- A seller that starts gives back every place without a stored deposit. No
  opening is in progress at that moment.
- From the moment the opening is stored, which is before the seller signs or
  sends the deposit, none of these rules apply. The place is kept and only ADR
  0086 can release it: the deposit must first be unable to land, and then be
  absent from the chain in two checks. If it landed, the session adopts its
  channel.
- A place given back can never be used to send a deposit. Storing an opening
  requires the session's own row in the index, under the lock of the index.
- A buyer that was cut opens again at once with the same signed deposit or with
  new terms. It does not wait for an expiry.
- The place is given back by the owner of the index, under its lock and in this
  order: first the row, then the record. A record that holds nothing and never
  had a channel is deleted with its folder, so openings that are cut leave
  nothing on disk. A buyer that had a channel keeps its record and its history,
  and so does the buyer of the old single session file. Only the row leaves the
  index.
- A buyer that returns uses the record it has. The index never asks for a new
  empty record in its place, because that request would fail for a record with
  history, and a request that cannot be completed stops the whole index.

## Consequences

- If another buyer takes the last place between a cut and the return of the
  first buyer, the first one is answered as busy. It has sent nothing.
- The stored formats and the wire format do not change.
- If the disk refuses the write that removes a row, the index stops answering
  every buyer until the seller starts again, as for any other failed write of
  the index. The start then gives the place back.
- An older version could leave a row that asks for a new record where a buyer
  with history already had one, and then never start again. Such a row is
  accepted at start when that record holds nothing.
- An older version could also leave a renewal deposit in the old single session
  file while the index names an empty record of its own. That seller still
  refuses to start, and its file is not changed: the deposit is real and an
  operator has to repair the index. This version no longer creates that state.
- If the seller is killed between removing a row and deleting its empty record,
  the folder stays until that buyer returns. It holds no place.

## What kept a reservation before, and still holds

Two tests kept such a reservation on purpose. What they protect stays checked:

- `seller-pristine-reservation`: a buyer whose reservation expired returns with
  new terms, asking for terms sends no deposit, and an opening that is not
  confirmed keeps its place and is restored after a restart.
- `seller-session-registry-native`: a seller stopped between writing the row and
  writing the record starts again without sending a deposit, and that buyer
  opens.
