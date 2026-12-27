# ADR 0050: A payment in doubt blocks only its own seller

- Status: Accepted
- Date: 2026-12-22
- Owners: Gyblos maintainers
- Amends: [ADR 0030](0030-channel-reconciliation.md),
  [ADR 0031](0031-expired-interrupted-requests.md) and
  [ADR 0040](0040-warm-paid-requests-without-chain-reads.md), for what an
  uncertain payment blocks

## Context

A buyer that is killed, cut off or refused during a paid question may not know
whether the seller charged it. The rule was that such a question on any channel
blocked every new question, free or paid, to every seller, until it was
reconciled. One seller that went away could stop a buyer for as long as its
channel lasted.

That was wider than the risk. A channel is a fixed deposit to one seller. A
question in doubt can cost at most what its own channel holds, and nothing
another seller does can change it. What must never happen is spending the same
money twice or asking the same question twice.

## Decision

A payment in doubt blocks new questions to its own seller, and to no other.

- **Other sellers:** free and paid questions to them continue at once. They do
  not wait for the seller in doubt to answer.
- **Money:** the whole deposit of a channel in doubt stays committed. It counts
  against the wallet, the continue limit and `max_channels`, also while the
  wallet still shows a deposit that is on its way. An API key keeps the amount
  it reserved for the question.
- **The question:** it is never sent again automatically while it is in doubt
  ([ADR 0070](0070-ask-again-when-a-question-is-cut-unread.md) says when a
  question that was cut is asked again). Once the buyer signed for part of its
  answer, the same text with the same key is refused by every paid seller, and
  by a free seller chosen automatically, while the payment is in doubt and after
  it is settled. A person can still select Free for it.
- **Records:** no journal, reservation or lock is cleared without proof.
- **Recovery:** the buyer asks the seller by itself, at startup and in the
  background, after one second at first and at most one minute apart. A new
  question to that seller asks right away. When the seller is reachable, the
  person does nothing.
- **Selection:** automatic selection leaves out a seller in doubt while another
  one qualifies under the same limits. A question fixed to the seller in doubt
  is refused unsent with the existing codes.
- **What still stops everything:** a payment record that cannot be read or
  written, or that contradicts the catalog. That is damage to the evidence, not
  doubt about one seller.

The doubt ends with one of these proofs:

1. The journal shows that the question was never recorded, so it was never sent.
2. The seller's snapshot shows the same channel, open, with the buyer's total.
   The question was not charged.
3. The chain shows the final settlement of the channel.

With proof 2 the seller may still hold the cut question and refuse the next one
as busy. The buyer then closes that channel with the total both agree on, gets
the rest of the deposit back and opens a new channel for the next question. A
seller can give the same refusal for a moment while it attends another buyer. So
the buyer closes at once only when the seller's snapshot still reserves an
amount; with nothing reserved it closes on the second refusal in a row.
[ADR 0054](0054-seller-turn-covers-the-answer.md) limits that second case to
sellers that do not say they are attending another buyer. A refusal that arrives
after text was shown proves nothing and leaves the question in doubt.

A channel closed after part of an answer was charged is a closed channel like
any other: its charge is proven, its deposit is back, and the same seller can
open a new one. Before, the buyer looked only for free sellers until the old
channel expired.

A seller may also close a channel while the buyer is off, for example when the
channel ran out. When the chain shows that close and the journal does not, the
buyer records it before it answers for that seller, so the next question opens a
new channel. Before, it refused that seller until a withdraw or the expiry.

A key's reservation that an earlier run left behind is released at zero when no
pool row, journal or closed generation of that seller holds its question. The
buyer records a question before it sends it, so the missing record is the proof.
A reservation of the current run never uses this proof, because its question may
not be recorded yet.

A key's reservation whose answer the open channel already records as accepted is
counted at the exact amount signed for it, as approved, like an answer that
ended normally. The signature cannot be taken back, so nothing is gained by
waiting for the channel to close.

## Consequences

- A seller that never answers costs the buyer that seller, and its deposit until
  the channel ends, but no other work.
- Several questions can be in doubt at once, one per seller. Each has its own
  recovery.
- After a kill in the middle of an answer, the same seller can stay busy for
  about 30 seconds: it holds the old connection until it times out. The buyer
  waits or uses another seller.
- Closing a held channel needs one settlement on chain and the next question a
  new deposit. The seller's own rules for a question it already worked on do not
  change.
- The buyer trusts the seller's snapshot only when it agrees with its own total.
  A seller that lies gains nothing, because it can settle only what the buyer
  signed.
- An API key can be created while a reservation of another key is under review.
  The new key is refused for the same seller, not for others.
- The desktop app applies the same rule to its own chat ledger: a question in
  doubt keeps the most it can cost committed and does not stop the chat. The app
  saves the reference of a question only after the buyer recorded it, so for
  chat the missing record is proof at once: a question that no pool row, journal
  or closed generation of its seller holds was never charged. This also holds
  after the same seller answered another question.
- An older version of the app ignores the list of chat questions in doubt and
  drops it when it saves. The buyer's own records still protect the deposit.
