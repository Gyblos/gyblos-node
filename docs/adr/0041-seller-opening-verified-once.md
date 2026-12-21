# ADR 0041: Verify a channel opening once on the seller

- Status: Accepted
- Date: 2026-12-21
- Owners: Gyblos maintainers
- Amends: [ADR 0040](0040-warm-paid-requests-without-chain-reads.md), which kept
  the opening verification unchanged and sent the deposit settle over the live
  RPC.

## Context

A buyer's first paid request opens a channel, and the seller verified the same
deposit up to three times before answering: once when the session is created,
again before the opening is stored, and a third time inside the SDK settle that
submits the deposit. The second and third verifications reread accounts the
first had just read: the mint, the three token accounts, the channel and the
slot. The fee payer funds check then ran only after the read that looks for the
deposit on chain. Each read is a sequential RPC round trip on the cold path
(#1463).

## Decision

- Creating a session for an opening verifies its deposit as before. When the
  opening that follows is the same canonical opening, the seller stores it
  without verifying it again. The skip lasts until the first open of that
  session, even one refused before the opening is stored; an opening that is
  different is verified again. The SDK settle still validates the deposit, over
  the cached accounts below, with a live slot read.
- The deposit settle reads accounts through the per-session cache of ADR 0040,
  which the first verification filled moments before. An account that was
  missing is never cached, so the check that the channel is not already open
  reads the chain. Claims and closes still use the live RPC.
- The fee payer funds check starts with the read that looks for the deposit on
  chain. Its result counts only when no deposit was found; a deposit already on
  chain is accepted as before even if the fee payer could not pay for a new one.
  On that path the check's reads (one balance and three rent exemptions) are
  spent for nothing.

Measured once with the native lab test, the seller's signer reads while it opens
a channel went from ten (eight account reads and two slot reads) to four (three
and one). The test asserts that no account the first verification found is read
again and that the slot is read once.

## Unchanged

- The first verification of the deposit, the payer binding and the fee wire
  check.
- The chain enforces the deposit: a buyer whose balance changed after the
  verification fails the settle's simulation, which runs on the live RPC. The
  race between that simulation and the broadcast, which skips preflight, is
  unchanged.
- ADR 0011 absence proofs and the opening lease that forgets an opening only
  when the chain never showed it.
- No wire, journal or store change.

## Consequences

- A new seller works with old and new buyers, and an old seller with new buyers:
  only the seller's own order of reads changes. Sellers benefit from updating, a
  faster first answer and fewer RPC reads, but are not required to.
- The deposit settle may run on token balances read during the same opening
  rather than at its own moment; the simulation and the chain remain the check.
- The SDK remembers the confirmation slot of a transaction in the scheme that
  sent it, and later channel reads ask for a slot at least that recent. The
  deposit is now sent by the scheme that checks vouchers, so a claim or close in
  the same process no longer waits for that slot. On an RPC that lags behind the
  deposit, such a claim or close reads the channel as missing and fails closed
  until the next attempt; a restarted seller never had that slot.
