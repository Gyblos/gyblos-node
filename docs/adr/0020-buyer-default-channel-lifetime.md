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
comes from setup or from a hand edit. Guided CLI setup writes the default
constant, and advanced CLI setup has no lifetime field. A command-line config
keeps whatever lifetime it holds.

## Decision

- The buyer default lifetime is `BATCH_SESSION_DEFAULTS.maxLifetimeMs` minus a
  10-minute clock margin: 85800000 ms (23 hours 50 minutes). Guided CLI setup
  and desktop setup write it.
- Desktop: at each desktop start, a config whose `channels.lifetime_ms` is
  exactly 3600000 is rewritten to 85800000 without a notice. This runs on an
  ordinary start (through the settings pass that also removes retired keys) and
  on a maximum change (through the desktop policy). Other lifetime values are
  kept. A maximum change still sets the request ceiling, as before.
- Desktop config with no `[channels]` table: a maximum change writes the default
  session, which is now the new default. Before this ADR it wrote the one-hour
  default.
- Desktop lock: the settings pass takes the buyer's init lock only when the
  config needs a change. If another live process holds that lock, a config whose
  only change is the lifetime is left unchanged for this start and migrates on a
  later one. Any other lock failure, an unusable lock path included, fails the
  start. A config with retired keys or a missing config fails as before when the
  lock is busy.
- Command line: a config is never rewritten for this. A command-line profile
  keeps the lifetime it holds, including an explicit 3600000.

The seller limit and the configuration range (5 minutes to 24 hours) are
unchanged.

## Consequences

- A channel can hold its deposit for up to 23 hours 50 minutes, instead of one
  hour. The deposit amount, the renewal budget and the request ceiling are
  unchanged.
- The buyer's acceptance window widens with the lifetime: a new or migrated
  profile accepts seller terms up to 23 hours 50 minutes, where it accepted one
  hour before. The seller cannot widen it, because the seller's reply must match
  the terms the buyer generated.
- Idle-deposit release (ADR 0016) is unchanged. The buyer frees a live channel's
  refundable balance for a new seller only while `automatic` is on and
  `when_exhausted` is `continue`; with `stop`, `ask`, or `automatic = false` it
  does not free one early. Separately, the seller closes an open channel that
  has had no requests for 10 minutes (`BATCH_SESSION_DEFAULTS.idleMs`) in every
  mode, when the channel has no requests, an unsigned request, or at least 0.01
  USDC settled. A channel whose served requests total less than 0.01 USDC stays
  open until expiry. If the seller stays offline, the deposit is held until
  expiry.
- Expired channels are returned by the running buyer's expiry check. It is keyed
  to `expiresAt`. After reconciling with the seller, it asks for the withdrawal
  10 minutes after expiry (`BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs`)
  unless a settlement is observed. The funds return after the withdraw delay,
  900 seconds by default. The lifetime length does not change this path.
- The rewrite writes the whole config file. Hand-added comments are dropped, and
  implicit parser defaults are written out. Desktop saves already behave this
  way.
- Migration matches the exact value 3600000. A hand-edited desktop config with
  that value is migrated too. The desktop has no control that writes it, so the
  rule has no exception.
- A user who writes 86400000 by hand is still accepted by the buyer's range and
  can be refused by a seller whose clock is behind. This ADR does not change
  that.
- ADR 0016 describes the one-hour wait as historical context; it is not revised.
