# ADR 0016: Free an idle channel's deposit when a new seller needs it

- Status: Accepted
- Date: 2026-12-17
- Owners: Gyblos maintainers

## Context

Once the wallet's USDC was locked in open channels, a new seller's opening could
not be funded, even when every channel was idle and nearly unspent. The question
was refused until a channel expired, up to an hour later.

## Decision

When a fresh opening cannot be funded from the spendable balance (ADR 0015), the
buyer closes idle open channels one at a time, least recently used first, and
stops once the balance reaches the opening floor: the minimum deposit or the
question reserve (ADR 0014). It then opens the new channel with the freed
balance.

- A channel is idle when it is open and has no request in flight, no
  reservation, no uncertain or unsettled payment, no pending opening, is not
  being renewed and has not expired. The seller being opened is never closed.
- The close is the existing cooperative close, bounded by its existing deadline.
  Each refund counts once, from its settlement; the balance is not read again to
  count it.
- A close starts only when the idle channels can cover the floor. Otherwise
  nothing is closed and the opening is refused as before.
- If the close does not return in time, the question is refused as never sent
  with `PAID_BUYER_BALANCE_FREEING`. The channel stays open, the question does
  not retry the close, and no journal or lock is cleared.
- Stop mode, ask mode and automatic opening off never close a channel for an
  opening.

## Consequences

- The new channel can be smaller than the default deposit: freeing stops at the
  floor, not at the full deposit.
- A closed seller gets a new channel the next time it is needed, under the same
  settings.
- If the quote expires while a close runs, the question is refused after the
  close and the refund stays in the wallet.
- Ask mode does not free channels, because closing another channel needs a
  confirmation the command line cannot give.
- The desktop shows the refusal with its existing busy reason; a dedicated line
  needs a copy decision.
