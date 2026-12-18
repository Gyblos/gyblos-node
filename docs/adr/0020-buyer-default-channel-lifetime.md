# ADR 0020: Buyer default payment channels last 23 hours 50 minutes

- Status: Accepted
- Date: 2026-12-18
- Owners: Gyblos maintainers

## Context

A buyer's default payment channel lasted one hour (`lifetime_ms = 3600000`),
written by guided CLI setup and by desktop setup. Sellers already accept a
session up to 24 hours (`BATCH_SESSION_DEFAULTS.maxLifetimeMs`), so a longer
buyer default needs no seller change.

A seller refuses a fresh session whose `expiresAt` is more than 24 hours after
the seller's own clock (`packages/node/src/seller-sessions.ts`). The buyer
computes `expiresAt` from its clock. At exactly 24 hours, a buyer clock that
runs even one millisecond ahead of the seller's makes the seller refuse the
session, so the default must sit below the seller's limit.

The desktop app has no lifetime control, so a desktop `lifetime_ms` of `3600000`
can only have come from setup. The CLI writes `lifetime_ms` from an explicit
value the user keeps.

## Decision

- The buyer default lifetime is `BATCH_SESSION_DEFAULTS.maxLifetimeMs` minus a
  10-minute clock margin: 85800000 ms (23 hours 50 minutes). Guided CLI setup
  and desktop setup write it.
- Desktop: at each desktop start, a config whose `channels.lifetime_ms` is
  exactly 3600000 is rewritten to 85800000 without a notice. This runs on an
  ordinary start (through the retired-settings pass) and on a maximum change
  (through the desktop policy). Every other value is kept.
- Command line: a config is never rewritten for this. A command-line profile
  keeps the lifetime it holds, including an explicit 3600000.

The seller limit and the configuration range (5 minutes to 24 hours) are
unchanged.

## Consequences

- A channel holds its deposit for up to 23 hours 50 minutes plus the withdraw
  delay, instead of one hour.
- Idle-deposit release (ADR 0016) is unchanged. It frees a live channel's
  refundable balance for a new seller while the policy allows it (automatic on
  and `when_exhausted` not `stop`). With `stop`, or with `automatic = false`,
  the held deposit is not released early, so a new seller can wait up to the
  full lifetime instead of one hour.
- Expired channels are returned by the running buyer's expiry check, which is
  keyed to `expiresAt`, so the length of the lifetime does not change that path.
- Migration is by exact value, so a desktop user who set 3600000 deliberately
  cannot be told apart from setup. The desktop has no control for it, so the
  rule has no exception.
- A user who writes 86400000 by hand is still accepted by the buyer's range and
  can be refused by a seller whose clock is behind. This ADR does not change
  that.
- ADR 0016 describes the one-hour wait as historical context; it is not revised.
