# ADR 0013: Check unsent openings at buyer start and count only deposits with a recorded first payment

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
  its deposit is not pending. A deposit is pending until the buyer records the
  first payment on the channel, which happens after the seller confirms the
  deposit. Such a channel stays listed with its state.
- `gyblos buyer channels --json` rows carry `depositPending`, so the desktop and
  the command line use the same fact.

## Consequences

- A pending deposit is not counted until the first payment on it is recorded,
  which happens after the seller confirms the deposit. The buyer does not read
  the chain when it lists channels, so it cannot tell a landed deposit from a
  missing one there. The held figure can read low for that window.
- The start pass applies the same absence proof and release as a pick, without
  user action. The open follow-up in ADR 0011 stays a release gate.
- `depositPending` is a new additive field in the local channel listing.
