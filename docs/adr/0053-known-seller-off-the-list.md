# ADR 0053: Keep a seller with an open channel while the index does not list it

- Status: Proposed
- Date: 2026-12-23
- Owners: Gyblos maintainers

## Context

A seller leaves the index while it answers and comes back when it ends. The
index accepts 10 records per minute from one NodeId, and one answer that meets a
publishing turn costs three: a withdrawal, a catalog and a presence. A
conversation with 11-second answers spends that quota in about half a minute.
The seller then stays off the list, free and reachable, until the minute has
room again.

A buyer that uses any public seller took both its sellers and its model names
from the index. In a measured conversation the first three questions were
answered and every question from second 35 to second 65 was refused with
`FREE_BUYER_MODEL_NOT_FOUND`, although the buyer had an open channel with that
seller and an answer from it seconds before. With a second seller on the list,
the question went there and paid a second deposit.

The one-second wait of [ADR 0035](0035-renewing-catalog-retry-series.md) covers
the gap between two records. It cannot cover half a minute.

## Decision

A seller stays known to a buyer process for 90 seconds after it answered a paid
question, while the buyer has a usable channel with it: open, not expired, with
no opening or funding pending, not retired and not stopped by the buyer. Money
for the question must be in that channel: see below. The 90 seconds are the
longest life of a presence (`PUBLIC_RECORD_LIMITS.presenceLifetimeMs`), so a
known seller lasts as long after its answer as a listing would.

The rule applies only if the buyer saw that seller on the public list within the
last 10 minutes. Each answer starts the 90 seconds again, so without this bound
a seller removed from the index could keep a conversation going until its
channel ends. A free seller is listed again well before 10 minutes: its
publication quota is per minute. Both times are kept in the process only, for
the last 4,096 listed sellers.

The buyer sees the list only when a question reads it. In a conversation without
pauses that read comes just before the seller is listed again, so a healthy
seller could go unseen for the whole 10 minutes, and the next question would pay
a deposit to another. After 5 minutes unseen, the buyer waits one second and
reads the index once more before it chooses. It does so once per question, until
it sees the seller. The question after an answer longer than 10 minutes also
gets that second read; if it does not show the seller, the seller is dropped. A
configured seller does not need it. The second read has 3 seconds, is skipped
when the first one took longer than that, and never removes the candidates the
first one found.

While a seller is known and a read of the index does not show it:

- it stays a candidate for paid questions on the model it answered. This holds
  for a configured seller, and for any seller when open discovery is on;
- the buyer asks the seller itself for its signed catalog and presence, instead
  of using the records it remembers, because the seller renews them without the
  buyer seeing it. Catalog, presence and price share the usual steps, and the
  first contact has the quote window (3 seconds) instead of the 10-second
  snapshot deadline;
- its model stays in the list the buyer serves.

Nothing else changes. The owner is checked against the registry, replay barriers
apply, price limits and confirmed prices apply to the signed quote, and a seller
this request excluded is not brought back. A listed seller is used as listed,
including when its listing no longer fits the request. A pin still wins.

A seller that is a candidate only because of this rule is paid only from the
channel it has. That is every one the buyer did not configure, and a configured
one whose remembered records had expired. The mark stays until the list shows
the seller, also after the 90 seconds and the 10 minutes, because asking the
seller makes its records current again. If that channel cannot cover the
question, the buyer makes no new deposit with it: it chooses again among the
other sellers whose prices are no higher than that seller's, as for any
replacement. With none, the one-second wait of ADR 0035 applies: if the list
then shows the seller, it is a listed seller again and can get its new deposit.
If nobody within that price is left, a dearer seller within the buyer's own
limits gets the question, because without this rule it would have gone there at
once; never instead of a seller the buyer pinned. Otherwise the question fails
with `PAYMENT_SESSION_REPLACEMENT_REQUIRED`. A seller the question was only
waiting for does not hold it; a pin does, unless the buyer allowed another
seller. A deposit the buyer confirmed for that question is honored.

A seller that cannot be reached is forgotten at once, without the usual
30-second cooldown, so it is used again as soon as the index lists it. A seller
that answers with a refusal is not forgotten. One that sends its records and
then does not answer the price request is set aside for 30 seconds, like a
listed one.

A seller also says no for a moment while it is listed and free. About every two
minutes, between two answers, it checks its engine: it answers busy during the
check, and that its catalog changed until the new one is signed. (Sellers with
[ADR 0055](0055-serving-during-an-engine-check.md) go on serving during most
checks; this rule also covers earlier ones.) A question that arrived then went
to another seller at once and paid a second deposit. In two measured
conversations that happened 117 and 207 seconds after the start. So the seller
of the buyer's newest open channel, the one automatic paid selection already
prefers, is asked again before another one is accepted: after 250 ms, 750 ms and
2 seconds more, and never for longer than 6 seconds in all. The price already
obtained from the other seller is kept, so if those attempts fail the question
goes there without choosing again. For the next 30 seconds the buyer still asks
the first seller first, but does not wait for it. The first seller is not set
aside: its channel may be the only money the buyer has left. Free questions,
pinned sellers and buyers without a channel are unchanged.

A configured seller whose remembered records are still current is used from
those records, as before this decision, without the 3-second limit.

## Consequences

- A conversation continues while its seller is off the list, with the same
  channel and no second deposit. Several questions at once can still open a
  channel with another seller, as they do when the seller is listed.
- A seller that left costs one question up to 3 seconds more. That question then
  goes to another seller or fails with its reason.
- A seller an operator removes from the index can still answer a buyer that
  found it there and has a channel with it, for 10 minutes at most after the
  buyer last saw it on the list. The registry check still stops an identity that
  changed owner, within the 5 minutes a registry answer is reused.
- The 10 minutes do not bind a seller the buyer configured or chose by hand.
  Such a seller already stayed a candidate without the list, while the records
  the buyer remembers of it were current.
- A seller removed from the index costs its buyer one second more per question
  from minute 5 to minute 10. That second is waited inside the selection queue,
  so another question of the same buyer that is choosing a seller waits too.
- When the seller with the channel is really busy with somebody else, the
  question that moves to another seller takes about 3 seconds more, 6 at most,
  also when the buyer has a channel with that other seller. The wait is inside
  the selection queue. Questions in the next 30 seconds do not wait.
- The short wait covers a seller that says no when it is asked for a price. A
  check that starts after the price was given still makes that seller refuse the
  paid request as busy; the question then moves or fails as before.
- The mark on a seller used while off the list is kept in memory. A buyer that
  restarts while the records it saved of a configured seller are current can pay
  that seller a new deposit although the list does not show it.
- First questions, free questions, and a buyer process that has just started
  still depend on the index.
- If the index cannot be read at all, selection fails as before.
