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

- The app searches the payment channels program for the address of every channel
  whose payer is the wallet, with one `getProgramAccounts` call filtered by
  account size and payer, on the configured RPC. One `getMultipleAccounts` call
  then reads the wallet's USDC account and those channels from the same network
  state. The Gyblos RPC proxy refuses that method
  ([ADR 0032](0032-gyblos-rpc-proxy.md)) and stays unchanged.
- Each seller's current channel in the journal keeps the journal's amount, which
  knows what was spent and not collected yet. Every other channel, including one
  the journal replaced, counts its deposit minus what its seller settled. A
  channel the journal knows as settled is left out.
- The network is read before the journal. The journal names a channel before its
  opening is sent, so an own channel never counts as another one.
- The window counts those channels only while the USDC read with them is the
  balance it shows. Two RPC nodes can be at different points, and a refund or a
  new deposit would otherwise be counted twice. When they differ, the window
  keeps the last matching answer and asks for a newer balance.
- A failed search, one that takes over five seconds, an impossible amount or
  more than 99 unfinished channels is unknown, never zero. The last answer is
  kept only while the wallet balance has not changed.
- The result is only shown. **Available USDC**, spending limits, the choice of a
  channel and recovery do not use it.

## Consequences

- Two apps with the same wallet show the same Total, except for what one of them
  spent and its seller has not collected. The other app shows that part until
  the channel closes.
- An RPC that refuses `getProgramAccounts` leaves Total and the open channels
  unknown. Chat repeats the search less and less often, up to every five
  minutes.
- When the search finds no other channel and none was known, the balance shown
  is not compared with the one read beside it.
- An RPC node that is behind and finds no channel at all is not detected when no
  channel was known before: Total leaves it out until a later search finds it.
- **Billing → Channels** still lists only the channels of its profile, because
  using or closing a channel needs the journal.
