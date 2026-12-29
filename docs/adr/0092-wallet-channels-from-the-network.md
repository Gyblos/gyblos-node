# ADR 0092: The amounts in channels come from the network

- Status: Accepted
- Date: 2026-12-28
- Owners: Gyblos maintainers

## Context

The desktop app added the wallet balance, read from the network, to the channels
in the local journal of its profile. One wallet can have channels that journal
does not name: another Gyblos app or computer opened them, or the journal was
lost. **Total USDC** then left their deposits out and showed less money than the
wallet has. Earlier fixes changed when the two sources are compared, not where
the channels come from.

## Decision

- The app searches the payment channels program for every channel whose payer is
  the wallet, with one `getProgramAccounts` call filtered by account size and
  payer, on the configured RPC. The Gyblos RPC proxy refuses that method
  ([ADR 0032](0032-gyblos-rpc-proxy.md)) and stays unchanged.
- Channels the journal names keep the journal's amount, which knows what was
  spent and not collected yet. Every other channel counts its deposit minus what
  its seller settled.
- The network is read before the journal. The journal names a channel before its
  opening is sent, so an own channel never counts as another one.
- A failed search is unknown, never zero. The last answer is kept only while the
  wallet balance has not changed.
- The result is only shown. **Available USDC**, spending limits, the choice of a
  channel and recovery do not use it.

## Consequences

- Two apps with the same wallet show the same Total, except for what one of them
  spent and its seller has not collected. The other app shows that part until
  the channel closes.
- An RPC that refuses `getProgramAccounts` leaves Total and the open channels
  unknown.
- **Billing → Channels** still lists only the channels of its profile, because
  using or closing a channel needs the journal.
