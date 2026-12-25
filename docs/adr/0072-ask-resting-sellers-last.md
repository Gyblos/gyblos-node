# ADR 0072: Ask a resting seller when nobody else can answer

- Status: Accepted
- Date: 2026-12-25
- Owners: Gyblos maintainers

## Context

A seller that does not answer within the buyer's own 10 seconds, or refuses a
price, rests for 30 seconds, and longer when it fails again while another seller
answers. During that rest the buyer did not ask it, also when it was the only
seller that could answer. A seller that restarted in a few seconds was back, and
the next questions still ended at once with `NO_SELLER_CANDIDATES`, or with
`PINNED_SELLER_IN_COOLDOWN` for a chosen seller. Some agents stop at that error.

The same happened while the connection of an earlier question to that seller was
still closing, which takes up to 30 seconds after a crash: the buyer skipped the
seller without asking it.

The rest exists to prefer other sellers. With no other seller it only keeps the
buyer from noticing that this one is back.

## Decision

- Before a question ends because no seller can take it, the buyer selects once
  more and also asks the sellers that were already resting when the question was
  asked. In that selection it waits for an earlier connection to finish closing,
  within the same 10 seconds.
- It happens once per question, and only after the waits for busy sellers and
  for the list are over.
- A seller that failed after the question was asked is not asked again by that
  question, and a chosen seller is waited for only once. Questions that were
  waiting behind it take the same answer, so several at once do not wait one
  after another for a seller that is off.
- A seller that does not answer rests again, and the question ends with the same
  error and the same `Retry-After` as before.

## Consequences

- A seller that is back answers the next question.
- While the only seller is off, each new question takes up to 10 seconds to say
  so, instead of failing at once during the rest.
- After a crash, a question asked while the old connection is still closing may
  wait 10 seconds and not reach the seller, and so may the next ones until that
  connection has closed, up to about 40 seconds after the crash. None of them is
  sent or charged.
- Nothing changes while another seller can answer: a resting one is not asked.
- When this happens the question has not been sent, or it was cut and the seller
  proved that it charged nothing, so it cannot be charged twice.

## Alternatives considered

- Wait for the rest to end inside the question. With a seller that is really off
  the question would take up to 40 seconds to fail.
- Do not rest a seller after the buyer's own time limit. A seller that is off
  ends that way, and with other sellers every question would wait for it.
- A shorter rest for everybody. It moves the moment when a seller that is back
  is refused, and asks sellers that are off more often.
