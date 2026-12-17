# ADR 0010: Pick a paid model without a per-seller confirmation

- Status: Accepted
- Date: 2026-12-16
- Owners: Gyblos maintainers

## Context

The desktop app asked the buyer to confirm each paid seller before the first
message: a **Confirm seller** dialog with an editable **Maximum per response**
field, shown even when the channel terms were already saved. The per-response
maximum defaulted to an empty value, and a spending cap (`renewalBudgetAtomic`)
could block a new channel with **Channel spending limit reached** while the
wallet held enough USDC. The buyer had already set the deposit, lifetime and
maximum once in channel settings, so confirming again added friction without a
new decision.

The CLI already applies a price guard: a seller whose live price rises above the
listed price refuses the request with `PRICE_CHANGED`, and the buyer accepts a
lower or equal price.

## Decision

- Picking a paid model opens no seller confirmation. The saved channel terms
  apply. A profile without terms, or with no per-response maximum, is saved once
  with the defaults; the buyer types no amount. The default per-response maximum
  is one channel's default deposit.
- Topping up the wallet is the permission to spend. A dialog appears only for a
  blocker: an incomplete channel, an empty wallet (Add funds), a used channel,
  or a spending cap that stops a new deposit.
- The spending cap is optional and off by default. Without a cap the wallet
  balance is the only limit, so no pool limit notice is shown.
- A seller whose open channel still covers one response is used without a new
  deposit, even when a continue limit is used up. The pool still refuses a
  second deposit for that seller; the pick only stops asking for one it does not
  need.
- A seller that raises its price above the listed price is refused before
  anything is sent (`PRICE_CHANGED`), as today; a lower or equal price is paid
  at that price. For a pick, the price rise is the only price question the buyer
  is asked. An automatic route's first quote from a seller with no stored or
  listed price has no earlier price to compare with.
- A listed rate applies even above the buyer's price limits; the per-response
  maximum still applies.

## Consequences

- The desktop app no longer shows the per-seller dialog or the editable
  per-response field. The saved maximum is shown in Billing.
- A buyer who set a spending cap still sees the limit notice when the cap stops
  a new deposit.
- The price-rise review keeps the existing refusal and its **Review sellers**
  path. The mockup's price-rise dialog needs the old and new prices in the
  desktop reply, which is a buyer API change and is not part of this decision.
- Mainnet safety copy stays where the buyer deposits: onboarding and Add funds.
