# ADR 0054: A seller's turn covers only the answer

- Status: Proposed
- Date: 2026-12-23
- Owners: Gyblos maintainers

## Context

A seller answers one paid question at a time, and it refused everything else as
busy meanwhile. Two of the things it refused do not use the model:

- **The signature of an answer that was already delivered.** The buyer checks an
  answer, signs for it and sends the signature. When the seller was already busy
  with another buyer, the buyer took the refusal as a failure of the question.
  It threw the answer away and later sent the signature again, so the person
  paid for an answer they never saw. If the channel closed first, the seller
  lost its payment instead.
- **The opening of a new buyer's channel.** The buyer signs its deposit against
  a quote that lasts 30 seconds. A refused opening left it waiting for a deposit
  that nobody had sent, for up to two minutes. Several new buyers at the same
  time is the normal case for a new seller.

## Decision

The turn covers the answer, and as before the price quote, the check that comes
before a deposit and the close of a channel. A buyer that finds the seller busy
with one of those waits and asks again. Two things now go beside the turn:

- The seller takes a signature, whole or for a part of an answer, and tells a
  buyer the state of its channel at any moment. The lock of each buyer still
  orders what happens on its own channel.
- The seller opens the channel of a new buyer beside the answer in progress.
  Openings use at most half of the seller's places, and at least one. Another
  new buyer is refused as busy and hands its deposit over again. The check of
  the fee payer's SOL counts every opening in progress. A seller whose model
  failed takes no deposit. One that is checking its model takes it only while
  its previous check is still valid
  ([ADR 0055](0055-serving-during-an-engine-check.md)).

A question that has to wait for its turn is refused with its own code,
`PAID_EXECUTION_BUSY`. It is not the code for a channel that already has a
question, `PAYMENT_SESSION_BUSY`.

The buyer:

- delivers an answer that it checked and signed even when the seller does not
  acknowledge the signature. The payment stays pending with that seller only.
  The buyer sends the same signature again before its next question to that
  seller, and before it asks for a close. In an answer charged in parts this
  covers each ordinary part that finished being signed before the question's
  time ran out. The text of a last part that the seller holds back until it is
  paid cannot be shown. The buyer asks the seller what it has accepted, and if
  that part is not in it, never sends its signature again and closes the channel
  without paying for the part. Once the chain proves that close, the buyer owes
  nothing for the part and the same seller can open a new channel. A buyer that
  is still running does not choose that seller again until it restarts;
- hands the same signed deposit over again when the seller answers busy or
  closes the connection, after half a second at first and every two seconds
  later, so that several waiting buyers leave the seller free to answer. It
  stops when the quote ends and then looks for the deposit on chain, as after
  any lost reply. It never signs a second deposit for it;
- after `PAID_EXECUTION_BUSY`, asks for the state of its channel until the
  seller answers, releases the question at zero and keeps the channel, however
  many times this happens. An earlier seller has one busy code for everything,
  so with it the rule of [ADR 0050](0050-payment-in-doubt-blocks-one-seller.md)
  about a second refusal in a row still applies;
- never sends again a question that was stopped while it waited for that state;
- waits only once for a deposit that the chain does not show yet. Later
  questions check it one time and, while it does not show, end at once with
  `PAYMENT_SESSION_OPENING_PENDING`, never sent;
- ends a question that its only seller keeps refusing as busy after the time of
  one request;
- waits for its turn as it already did for a busy seller. The terminal chat says
  once that the seller is busy.

## Consequences

- Several buyers that ask one seller at the same time are charged exactly for
  the answers they receive.
- A new buyer opens its channel while the seller answers somebody else. The
  quote and the check before the deposit still wait for the turn, and so does
  its question.
- A quote or an open channel does not promise the turn.
- An answer can be shown while its payment still waits for the seller. If the
  seller never takes the signature and closes the channel, it loses that
  payment.
- An updated buyer gets all of this from an earlier seller too, except when that
  seller stays busy for longer than the quote lasts.
- An earlier buyer cannot ask an updated seller for a quote
  ([ADR 0026](0026-control-buyer-access.md)). Its open channels still close with
  the right amounts.

## Alternatives considered

- Queue the openings of different buyers. A quote could end while its buyer
  waits in the queue.
- Raise the time a quote lasts. The buyer would still wait for a deposit nobody
  sent.
- Keep the answer from the person until the seller acknowledges the signature.
  The seller would decide whether a person sees what they already paid for.
