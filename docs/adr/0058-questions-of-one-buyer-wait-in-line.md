# ADR 0058: Questions of one buyer wait in line

- Status: Proposed
- Date: 2026-12-24
- Owners: Gyblos maintainers

## Context

A coding agent starts several subagents, and each one sends its own questions.
The buyer held four questions and refused the next one at once with HTTP 429.
Some agents stop at that error. A question that waited also used the 180 seconds
of its own answer, so behind two long answers it could end before it was sent.

A buyer runs two questions at a time, on different sellers, because a seller
serves one question of each buyer at a time.

## Decision

- Extra questions wait in the buyer. Each API key holds up to 16 questions,
  running or waiting, and the buyer up to 32. Beyond that, the answer is still
  HTTP 429.
- The keys take turns. Within a key, the question that arrived first goes first.
- While a question waits for another question of the same buyer, in line or for
  the seller that is serving it, the clocks of its answer stop, and they start
  again from zero after the wait. At the seller, this holds for the default
  `on_busy = "reroute"`; `wait` and `reject` keep their own rule.
- All the waits of a question share one allowance of ten minutes, including the
  waits for a seller that serves other buyers and for its requests per minute
  ([ADR 0060](0060-requests-per-minute-of-a-paying-buyer.md)). Those two keep
  using the time of the answer, and keep their own limit of 160 seconds.
- When the allowance ends in line, the answer is the HTTP 504 that says that the
  question was never sent, or an error event if the stream already started. When
  a seller asks for more time than what is left, the question ends at once with
  the reason of that seller, which says when to ask again.
- A question often reserves far more than it ends up costing, sometimes all that
  its key has left. Another question of that key that does not fit only because
  of reservations of running questions leaves its running place and waits until
  one of them ends. The buyer cannot always tell beforehand what a question will
  need, so one that would not fit either way can wait for them before it is
  refused. Reservations under review do not count, because they may not return.
- A seller that says it is busy is not rested, whatever the question that asked
  it had left to wait. Resting it made the next questions fail as if every
  seller had failed.
- A question that is cancelled gives its place back and is never sent.

## Consequences

- An agent with many subagents is slower instead of failing. With one seller,
  its questions are still answered one at a time.
- A client with a shorter limit of its own, such as the desktop app with 180
  seconds, can leave the line earlier. That is a cancellation like any other.
- A question can stay open for ten minutes of waiting plus the time of its
  answer, and the limit of 32 bounds how many do. A question that waits for its
  seller keeps one of the two running places.
- Two keys with 16 questions each fill the buyer, and the others get HTTP 429
  until one ends.
- The line is in memory only. Nothing in it is sent after a restart.

## Alternatives considered

- Only raise the number of questions held. They would still end at 180 seconds,
  before they were sent.
- Answer several questions of one buyer at a time on one seller. It changes how
  a channel is charged, so it is separate work.
