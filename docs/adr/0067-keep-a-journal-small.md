# ADR 0067: Keep a channel's journal small so its number of questions is not a limit

- Status: Proposed
- Date: 2026-12-25
- Owners: Gyblos maintainers

## Context

The buyer and the seller each keep a private journal for the pair, up to 512
KiB. It held every question of the channel in full, and every closed channel
with all its questions. A channel therefore took at most 128 questions, and
after about seven channels, some 900 questions, the journal was full: the buyer
could not open another channel with that seller (#1345).

A coding agent sends 128 questions in less than two minutes, and thousands in a
working day. Each change of channel makes it wait for one close and one opening
([ADR 0063](0063-replace-a-full-channel.md)).

## Decision

A channel ends because its deposit is spent or its time ends, not because of its
number of questions.

- **A paid question is folded.** When a journal holds 128 questions, both sides
  keep the newest 64 whole and fold the older ones that are paid into `folded`:
  their count, their total, and one row of 9 bytes for each one with the last 6
  bytes of its identifier and its charge. The newest 4,096 rows of a channel are
  kept. A question that is not finished is never folded.
- **A closed channel is folded when the journal needs room.** All its questions
  become rows. The journal keeps the two newest closed channels and adds the
  older ones to `archive`: the total they charged and the digests of up to 256
  answers that were cut. A retired channel, or an opened one without its
  settlement, is never archived.
- **An opening that never landed is forgotten only after a second look.** The
  buyer keeps the openings that the chain proved absent, because that answer can
  be wrong and the channel then holds a deposit. When a renewal needs their
  room, it asks the chain again about the oldest ones, beyond the 16 newest, and
  forgets only those whose account still does not exist. If the chain does not
  answer, or answers from before the first look, nothing is forgotten and the
  renewal is refused. A question never forgets an opening. An endpoint that
  gives the same false answer both times makes the buyer forget that deposit for
  good.
- **The identifiers of the 32 newest released questions are kept.** The older
  ones are only counted.
- **The seller folds its own journal with the same rules.**
- **No clock decides what is folded.** Only the number of questions and the size
  do, so clocks that differ or jump back change nothing.
- **Money is checked at every step.** The charge of the folded rows is part of
  the total that must equal the signed total, and folding is refused if it
  changes what the pair spent.
- **"Not known" is not zero.** A row that no longer fits is forgotten. While a
  reservation of an API key may depend on a forgotten question, the journal is
  marked `unsure`. A reader that does not find a question then gets `unknown`,
  which is a type of its own: only a question that the journal proves absent
  reads as a charge of zero.
- **`unknown` does not hold a key for ever.** The key counts the most that the
  question could cost, as approved and not as settled, and its seller works
  again. A question of the app's chat stays unconfirmed, and does not block
  other chats.
- **A channel takes 65,536 questions** (`maxChannelRequests`), as a last bound.
  At that number it is replaced as ADR 0063 describes.
- **A seller does nothing special at 128 questions.** Only a buyer of beta.19 or
  earlier stops there, and such a buyer gets no quote from a seller of this
  release, because it cannot prove its sign-in
  ([ADR 0026](0026-control-buyer-access.md)).

## Consequences

- 5,000 questions from one buyer to one seller were charged exactly. Neither
  journal passed 105 KiB, and the last hundred questions took no longer than the
  first hundred.
- An older seller still ends a channel after 128 questions, and the buyer
  replaces it. The journal of that seller still fills after about seven
  channels. It then refuses the next one, and the question ends without a
  charge, until that seller is updated. No wire value changes.
- Beta.19 and earlier refuse a journal that has `folded` or `archive`. A buyer
  or a seller must not go back to them after its journal was folded.
- An identifier has 16 bytes and a row keeps 6. Two questions of one channel can
  share them only by chance. The newer one is then refused before it is sent or
  charged.
- An identifier older than the rows that are kept is no longer recognized as
  used. That charges nothing by itself: every charge needs a new signature of
  the buyer over the total.
- One question that costs more than 16.777215 USDC does not fit in a row. A
  channel holds at most 5 USDC, so it cannot happen today.
- After a restart, the used amount of a key can include a question at its
  maximum instead of its real cost. It is never less than what was charged.
