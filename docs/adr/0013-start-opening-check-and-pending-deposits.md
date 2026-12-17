# ADR 0013: Check unsent openings at buyer start and keep pending deposits out of the held total

- Status: Accepted
- Date: 2026-12-16
- Owners: Gyblos maintainers

## Context

A buyer opening whose deposit never landed kept its deposit in **In open
channels** and **Total** until a seller was picked again or **Check status**
proved the opening absent. An uncertain first request on such an opening was
counted the same way. The absence proof from
[ADR 0011](0011-finalized-failed-opening-proof.md) ran only at those moments.

## Decision

- When the buyer starts, desktop and `gyblos buyer` alike, it runs the existing
  absence proof in the background for each pool opening with no request left.
  The pass is not awaited, its errors are recorded and not thrown, and it stops
  when the buyer closes. It does not change admission, payment, retry or
  deadlines.
- A release from that proof keeps the request the entry held when it was read.
  If a request was begun after that read, the release is refused; the absence
  checkpoint stays, and the normal resolution handles the request later.
- The desktop counts a channel in **In open channels** and **Total** only when
  its deposit is not pending. A deposit is pending while its opening is in
  progress (marked sent, its journal still shows the session opening, or its
  pool row is being renewed or replaced) and no payment is recorded on the
  channel. The mark clears when the first payment request on the channel is
  recorded, which happens after the deposit is confirmed on chain. Such a
  channel stays listed with its state.
- `gyblos buyer channels --json` rows carry `depositPending`, so the desktop and
  the command line use the same fact.

## Consequences

- A pending deposit is not counted until the first payment request on it is
  recorded, which happens after the deposit is confirmed on chain. The buyer
  does not read the chain when it lists channels, so it cannot tell a landed
  deposit from a missing one there. The held figure can read low for that
  window.
- An opening built on this machine but not yet marked sent is not pending, so it
  is counted, and its row stays listed as open or uncertain. The start pass and
  the reconciler do not probe it, because they require the mark. A paid request
  is refused while the row is unmarked, so nothing marks or sends it. The
  explicit withdraw path can prove it absent once its blockhash has expired;
  that expired case is not verified. This is a known limit and needs a
  follow-up.
- An opening whose deposit landed but whose channel expired before its first
  request began stays pending, and the absence proof does not release it.
- The start pass applies the same absence proof and release as a pick, without
  user action. The open follow-up in ADR 0011 stays a release gate.
- `depositPending` is a new additive field in the local channel listing.
