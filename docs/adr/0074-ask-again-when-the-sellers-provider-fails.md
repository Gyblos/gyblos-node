# ADR 0074: Ask the same seller again when its engine fails before answering

- Status: Accepted
- Date: 2026-12-25
- Owners: Gyblos maintainers
- Extends: [ADR 0070](0070-ask-again-when-a-question-is-cut-unread.md), with the
  same proof and the same limit of attempts

## Context

A seller that resells a hosted model answers `PAID_EXECUTION_ENGINE_UNAVAILABLE`
when its provider refuses a request with 429 or 503. Most of these refusals end
within seconds. The buyer already proved at once that nothing was charged, but
it ended the request with that error. An agent in the middle of a task then
stopped, or used up its own retries.

## Decision

The buyer asks the same seller again when a paid question ends with that error,
no part of the answer arrived, and the seller's snapshot proves that nothing was
charged.

- It asks at most 3 more times, after pauses of 2, 5 and 15 seconds. The pauses
  are `ENGINE_FAILURE_PAUSES_MS`, next to the limit of 3 that a question cut or
  left without a channel already had. All of them count against that one limit,
  so one kind of retry never multiplies another.
- Each try takes a new quote, which passes the price checks of any new quote. A
  seller that raised its price above what the person allowed is not asked again.
- A seller withdraws its price while its engine is not ready, and the buyer
  already waits about 10 seconds for a withdrawn price. A try that gets no quote
  counts as one of the 3, and the time that it took counts as part of the next
  pauses. A pause that this time already covers is skipped with its try, but the
  last try is always made.
- After a refused quote the buyer reads the price again to tell a price rise
  from an expired quote. It skips that second wait when the seller no longer
  lists the model, because there is no price to compare.
- During the pause the question is released at zero, the amount reserved by an
  API key is free and the buyer lets go of the connection to the seller, so the
  question keeps no place there.
- A pause that does not fit in the time of the question is not started.
  Cancelling ends the pause at once.
- After the last try the request ends with the error that it had before. A
  question without the proof is never repeated, nor is one that already showed
  text, and nor is `PAID_EXECUTION_UNSUPPORTED`.

## Consequences

- A short refusal of the provider is an answer that takes longer, also with
  sellers of earlier releases, because only the buyer changes.
- The error does not say why the engine failed. A failure that lasts, such as a
  rejected key at the provider, now takes about 22 seconds more to reach the
  person, plus the wait for a price in the last try.
- The seller does not tell the buyer how long its provider asked to wait. The
  buyer can't respect a longer wait than its own pauses; it stops after the
  third.
- Free questions keep their own rules.
