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
- That call also reads each seller's current channel in the journal by its
  address, so a search that misses a new channel cannot hide it.
- The reading decides whether a channel holds money; the journal only says what
  was spent and not collected yet. A channel of the journal counts the deposit
  the network shows minus the larger of what the journal spent and what its
  seller settled. Every other channel, including one the journal replaced,
  counts its deposit minus what its seller settled.
- A channel of the journal stops counting when the reading proves that its
  deposit was returned: its account no longer holds it, or the account is gone
  and the reading is past the slots in which the program keeps it. A missing
  account without that proof, for an opening the journal knows as confirmed, is
  a node that is behind, and the reading counts as failed.
- The network is read before the journal. The journal names a channel before its
  opening is sent, so an own channel never counts as another one.
- The window counts channels only while the USDC read with them is the balance
  it shows, also when the wallet has no other channel. Two RPC nodes can be at
  different points, and a refund or a new deposit would otherwise be counted
  twice. When they differ, the window keeps the last matching answer while it
  still explains the balance, shows no figure otherwise, and asks for a newer
  balance.
- The search competes with a question for the same RPC, so none starts between
  **Send** in Chat, its check included, and the first text of the answer. The
  app reuses the last reading, and applies to it the openings, recharges and
  returns the journal names since. None of them changes the total, so a set of
  them that explains the balance shown keeps it. The set is a guess: money from
  outside with the same amount as a pending movement looks like that movement,
  and Total is then wrong until the next reading. So a list built this way
  counts as unread and is asked again; during a question, only after a reading
  that failed, and never with a search before the first text. Without such a set
  the window shows no figure until the first text, and then reads. During the
  answer it reads once for each changed balance, again after a reading that
  failed or does not match it, and once more after the question ends. A question
  sent with an API key does not hold the search back: the journal cannot tell
  one that is running from one in doubt. At other times it reuses the reading
  for up to one minute, or for a whole opening, while the shown balance and the
  journal's confirmed deposits stay the same. When either changed otherwise, the
  reading no longer counts: the app reads again, or shows no figure until it
  can. **Refresh** always reads again, unless a reading is running.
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
- A refund, an opening or a recharge that landed counts once from the first
  reading that shows it, also before the journal records it and right after the
  app starts.
- A search that misses a channel this profile does not name is not detected when
  that channel was not known before: Total leaves it out until a later search
  finds it.
- What a seller collects from a channel this profile does not name can take up
  to one more minute, or until the question ends, to lower Total.
- **Billing → Channels** still lists only the channels of its profile, because
  using or closing a channel needs the journal.
