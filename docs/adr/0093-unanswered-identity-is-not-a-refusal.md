# ADR 0093: An unanswered identity read is not a refusal

- Status: Accepted
- Date: 2026-12-29
- Owners: Gyblos maintainers

## Context

Before it asks a seller for a price, the buyer reads the seller's registration
on the network. A public RPC sometimes does not answer or limits the reads. One
failed read counted the same as a denied identity: the model looked unavailable,
and Auto skipped that seller for five minutes.

## Decision

- Only an answer from the network can deny an identity. A read that got no
  answer, a rate limit, an RPC error or a timeout is unanswered.
- The buyer repeats an unanswered read up to two times, after 0.5 and 1.5
  seconds. All tries of one seller fit in the existing 5-second limit of a
  lookup, and one choice of seller waits for no try that would start more than 3
  seconds after its first failure. The background refresh does not repeat reads.
- An unanswered seller stays refused for that question. It is never asked for a
  price, sent a question or paid. It is not remembered as refused, so the next
  question reads it again. A denied identity is still remembered for five
  minutes.
- When the seller the question is for stays unanswered, or no other seller can
  serve and some seller stayed unanswered, the refusal is
  `SELLER_VERIFICATION_UNAVAILABLE` instead of `PINNED_SELLER_REJECTED` or
  `NO_SELLER_CANDIDATES`. Its text is
  `Gyblos could not verify this seller on the network. Nothing was sent or charged. Try again in a moment.`
- That code and text are used only while the question was sent to nobody. If a
  seller already received it, the code is `NO_SELLER_CANDIDATES`.

## Consequences

- One failed read delays a question by about half a second and does not stop it.
- While the RPC does not answer, a question that no verified seller can serve
  fails about 2 seconds later than before.
- Auto still uses the sellers it could verify. A verified identity is reused for
  five minutes, as before.
- An RPC that keeps a connection open without answering uses the whole 5 seconds
  of a lookup, so that read is not repeated.
