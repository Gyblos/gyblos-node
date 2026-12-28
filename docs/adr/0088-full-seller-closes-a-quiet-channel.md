# ADR 0088: A full seller closes a quiet channel for a new buyer

- Status: Accepted
- Date: 2026-12-25
- Owners: Gyblos maintainers
- Amends: [ADR 0020](0020-buyer-default-channel-lifetime.md), its seller idle
  close paragraph, and [ADR 0029](0029-seller-unused-channel-idle-window.md),
  both when every place is taken

## Context

A seller keeps at most `max_sessions` unfinished channels, 16 by default. A
channel that spent at least 0.01 USDC closes after 10 minutes without use, and
one that was never used closes after an hour. One that spent less than 0.01 USDC
stays until its terms expire, up to 24 hours, so that the seller does not pay
for a close that settles almost nothing. A full seller then has no place for a
new buyer.

## Decision

- When a new buyer asks for a place and every place is taken, the seller closes
  the channel that has been quiet longest. The buyer gets the busy answer it
  gets today and waits, or goes to another seller.
- Only an open channel that has been quiet for at least 10 minutes can be
  chosen. Between channels that have been quiet equally long, the one with the
  smaller signed total goes first.
- A channel is never chosen while it has a question in progress, an answer
  without a signature, or a recharge that is running or can still land. The
  seller checks this again, inside the lock of that channel, right before the
  close. A question that arrives first keeps the channel.
- The close is the normal one: it charges the last signed total and returns the
  exact rest. The buyer that lost its place opens another channel with its next
  question, as after any close by the seller: only with automatic opening on and
  within its limits.
- The seller reads the places again right before it chooses, so a place that
  became free in the meantime, because another close ended or a channel closed
  by itself, does not cost another buyer their channel. A place that becomes
  free after that read still can.
- The seller closes one channel at a time for this reason, and at most 16 in any
  60 minutes for all buyers together. The next close can start once the last one
  is final, also when the seller learns that later, in its regular check. If a
  close does not finish, the next one waits until 110 seconds after it started,
  and the same channel is not chosen again within the hour.
- The quiet time and the limit live in `SELLER_IDLE_PLACE` in
  `packages/config/src/batch-session.ts`. They are not settings.

## Consequences

- A seller with a free place closes nothing: small channels keep their 24 hours.
- The seller pays the network fee of at most 16 extra closes an hour. The limit
  is held in memory, so a restart starts it again.
- Two new buyers can both be told that the same place is free. The one whose
  deposit arrives second keeps offering it until its price quote ends, at most
  30 seconds. If no place is free by then, its question ends with an error, once
  the chain proves that the deposit never landed or when its time runs out.
  Nothing is charged. This was already so when a place became free by itself.
  For ten minutes after that, that buyer's next question does not wait for this
  seller while it is still full, except with `wait`: it ends at once as busy if
  no other seller answers.
- A question that a seller was answering when it stopped keeps its channel until
  the buyer asks again or the terms expire.
- A buyer that stopped using a channel because its seller settled it early does
  not wait for a place there, except with `wait`. The seller still holds the old
  channel and refuses another one, so the question ends at once as busy if no
  other seller answers. Its record keeps that, so it does not wait either if the
  old channel has ended and the seller is full.
