# ADR 0064: An API key waits for the owner only after the owner closed the channel

- Status: Proposed
- Date: 2026-12-24
- Owners: Gyblos maintainers

## Context

Without a continue limit, an API key could not open a channel with a seller
whose earlier channel had closed, unless that channel was full or was never
charged. It got `PAYMENT_SESSION_CLOSED` until the owner asked that seller a
question. A seller closes a channel after ten minutes without a question, and
every channel ends after 24 hours. A coding agent that waited for a person
during lunch then stayed stopped, with money and a limit left on its key.

The rule existed for one case: a person who closes a channel does not want a
tool to open it again at once.

## Decision

- Under `continue`, a question from an API key opens a new channel after any
  close, with or without a continue limit: the seller closed it because it was
  idle, because it counts fewer requests or for its own reasons, its time ended,
  or the buyer closed it to free an idle deposit. The key's own limit, the
  wallet balance, `max_channels` and the continue limit still apply.
- The exception is a channel that its owner closed by hand: **Close** in the
  app, `gyblos buyer channels close`, `/settle` or a withdrawal. Without a
  continue limit the key waits for a question from the owner, as before.
- The buyer writes that in the journal of the channel before it asks the seller
  to close or settles an answer that was cut, so it also holds when the close is
  confirmed later or the buyer restarts. A question asked after it and answered
  on that channel removes it: the close did not happen and the channel is in
  use. A question that the seller refuses because the channel is closing leaves
  it, and so does an answer from before the close whose payment is confirmed
  later.
- `ask`, `stop` and automatic channels off do not change.
- The record that a channel refused a question
  ([ADR 0063](0063-replace-a-full-channel.md)) lived in memory only for this
  rule. It is removed.

## Consequences

- A seller that closes its channels after each answer makes the buyer open one
  after another. Each one needs a new question and the final settlement of the
  previous channel, the seller pays the network fees, and the key's limit bounds
  the spending.
- The mark uses the journal's existing map of checkpoints, so the journal format
  does not change and an earlier release can still read it.
- A channel that the owner closed with an earlier release has no mark. A key can
  open a new one with that seller.
- The mark counts only while the pool catalog has a row for that seller. The
  catalog holds 16 rows, and a full one frees a closed row for another seller. A
  key can then open a new channel with the seller whose row was freed.
- After a buyer dies in the middle of a paid question, the key still waits until
  the chain proves what that question cost.
