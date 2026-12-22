# ADR 0015: Open a channel with the remaining balance below the default deposit

- Status: Accepted
- Date: 2026-12-17
- Owners: Gyblos maintainers

## Context

A fresh payment channel opened with the configured deposit, 1 USDC by default. A
wallet holding less than that was refused before any question was sent, even
when its balance could pay for the question.

## Decision

When the spendable balance is below the configured deposit, a fresh channel
opens with that balance if it is at least the minimum deposit (0.01 USDC) and
covers the question's reservation (ADR 0014). Otherwise the insufficient-balance
refusal stays as it is. The spendable balance is the wallet's token balance less
the deposits still opening for other sellers. An opening holds its chosen
deposit until it is allocated, so two openings started at once never spend the
same USDC.

A signed deposit counts as still opening until it lands. The buyer reads the
wallet balance and the channel accounts of those deposits in one
`getMultipleAccounts` call, so both come from the same block: a deposit whose
channel account is missing has not left the balance and is held back, and one
whose account exists has already left it. A missing account stops counting 1,500
slots after its open slot, when the payment program no longer accepts the
opening. The local record can't decide this: it says a deposit was sent, also
for a prepared channel that landed long ago and has had no question.

A signed deposit the seller doesn't have, or refused to send, isn't held back:

- Its question ended before the buyer sent the opening. A buyer that restarts
  can't tell this from a sent opening, so it holds the deposit back until the
  chain proves that it never landed.
- The seller answered that its fee payer can't pay for the opening
  (`PAYMENT_SESSION_FEE_PAYER_RENT`). The buyer already tells the user that no
  funds moved and to choose another seller, so that seller must be payable from
  the same balance. The refusal is saved in the channel's journal, because
  `gyblos buyer chat` ends on it and the next seller is asked by a new process.
  It is a new value of the existing "sent" mark, so an older release reads it as
  a sent opening and the buyer still never sends that opening twice.

Renewals and replacements keep the configured deposit. The default stays 1 USDC,
and the deposit a channel shows is the deposit it actually opened.

## Consequences

- The desktop judges a wallet against the minimum deposit. The buyer checks the
  question's real reservation at send time, so a question whose reservation is
  above the balance is refused then, with the existing message.
- The allocation-time funding check stays the authoritative guard. The held
  deposits only let concurrent openings see each other.
- The extra accounts are read only while another seller's channel is signed and
  has no charge yet. Otherwise the buyer makes the same single balance read.
- If the first deposit is signed and lands while the second opening's balance
  read is in progress, it can be subtracted twice. The error is always on the
  low side: the second channel is smaller, or its question is refused for
  insufficient balance.
- A seller could refuse an opening and still send it later. The next seller's
  deposit may then not fit the wallet, and its question waits for proof that the
  deposit never landed, as with any opening that doesn't arrive. No funds are
  lost.
- A signed opening the buyer never sent stays usable. If another seller's
  channel took that balance in the meantime, asking the first seller again sends
  it without a new balance check, and the question waits in the same way.
- Exhausted-channel replacements never shrink a deposit, as documented for the
  continue limit.
