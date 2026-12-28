# ADR 0083: A seller without a free turn answers busy

- Status: Accepted
- Date: 2026-12-23
- Owners: Gyblos maintainers
- Extends: [ADR 0054](0054-seller-turn-covers-the-answer.md) and
  [ADR 0049](0049-seller-generation-slots.md)

## Context

The transport runs two session requests at a time for each request the seller
answers at once, and lets as many wait. It closed the connection of the next one
without a word, and did the same to one that waited five seconds. The buyer
could not know whether its question ran, so it said that the question may have
been sent. Openings now go beside answers and use these turns too, so several
new buyers reach the limit sooner.

## Decision

- A request that finds no turn, or gets none within 2.5 seconds, is read and
  answered as busy, with the codes of ADR 0054: `PAID_EXECUTION_BUSY` for a
  question and `PAYMENT_SESSION_BUSY` for anything else.
- The seller runs nothing for it, counts no question for it and keeps the
  connection.
- The exception is the signature that pays for an answer, or a part of one, that
  the seller already delivered. The seller collects it without a turn, also from
  a new connection after the first was cut. Before it reads the chain it checks
  in memory that the buyer has an open channel, that the bill or the part is the
  one waiting for a signature, and that the channel's signer signed that exact
  total. Anything else is busy, and so is a signature already accepted. It
  collects at most as many at once as questions it answers at once, and one for
  each buyer.
- A question refused as busy never counts against the buyer's requests per
  minute, whichever limit was full: the turns of the transport, the paid
  operations or the seller's slots. A buyer that waits for its turn asks every
  two seconds, and would otherwise run out of requests and read a limit instead
  of a busy seller.
- The answer passes the same rate limit as any other session request, and the
  time to receive a request still counts from its first moment: five seconds, or
  longer for a long question of a buyer with an open channel
  ([ADR 0071](0071-long-paid-conversations.md)).

## Consequences

- The buyer treats it as any busy seller: it waits and asks again, and a
  question is released at zero.
- An earlier buyer keeps a question answered as busy in doubt until it asks the
  seller for proof, as it did when the connection was closed.

## Alternatives considered

- A turn kept for signatures. One buyer with an unpaid answer could hold it, and
  a seller that answers one question at a time would lose half of its turns.
- More turns or a longer wait. It moves the limit and does not remove the closed
  connection.
- `PAYMENT_SESSION_REQUEST_DECLINED`. It says that the seller ended a question
  of that channel, which is not what happened.
