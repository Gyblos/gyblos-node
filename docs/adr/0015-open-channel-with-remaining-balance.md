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
same USDC. Renewals and replacements keep the configured deposit. The default
stays 1 USDC, and the deposit a channel shows is the deposit it actually opened.

## Consequences

- The desktop judges a wallet against the minimum deposit. The buyer checks the
  question's real reservation at send time, so a question whose reservation is
  above the balance is refused then, with the existing message.
- The allocation-time funding check stays the authoritative guard. The held
  deposits only let concurrent openings see each other.
- Exhausted-channel replacements never shrink a deposit, as documented for the
  continue limit.
