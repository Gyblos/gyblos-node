# ADR 0056: Questions share one reading of the seller list

- Status: Proposed
- Date: 2026-12-24
- Owners: Gyblos maintainers

## Context

The buyer read the discovery index for every selection, and a question that
waits for a busy seller selects again on each attempt. The index allows 120
reads per minute for each network address, so several buyers behind one address
share that limit.

With two questions at a time to one paid seller, a waiting question also lost
its turn to newer ones, because a seller that became free went to whoever chose
it first. It read the index twice for each lost turn. In a test with instant
answers, the buyer passed the limit after 29 seconds and 38 answers. From then
on every question failed as if no seller offered the model, although the seller
was healthy.

## Decision

A seller that becomes free is reserved for the question of the same buyer that
has waited for it the longest. A question that is cancelled, or that moves to
another seller, gives the reservation back at once.

The questions of one buyer share the last reading of each model's list:

- A question uses a shared reading only if it was made after the question was
  asked, by the question itself or by another one, and for at most 10 seconds,
  the time the index itself keeps an answer. A new question always starts with
  the list of its own moment, so a seller that left gets no new deposit and does
  not turn the reason of an error into another one, and a seller that has just
  arrived is found.
- If the index refuses a read because of its limit, the last reading is used
  again, whatever question made it, until it is 90 seconds old, the lifetime of
  a presence. The index is asked again after 10 seconds.
- A shared reading is used only when it lists a seller, and the pinned seller
  when there is one. Entries that expired since the reading do not count, so a
  paid seller that is missing for that reason is kept as
  [ADR 0053](0053-known-seller-off-the-list.md) says. Otherwise the buyer reads
  again, and a refused read is an error, never proof that the seller is not
  listed.
- The second read, the one made before a seller or a model is reported as
  missing, is always a new one. It replaces the shared reading, so a seller that
  is gone from it does not come back. A reading that ends late never replaces a
  newer one.
- A shared reading does not count as seeing a seller again (ADR 0053).

## Consequences

- A question costs about one index read, plus one for each 10 seconds that it
  waits, and no longer two for each turn it loses. A reading shared between
  successive questions would cost less, but a person would then get the seller
  or the error of a list that is no longer true.
- A seller that leaves the list while a question waits can still be asked by
  that question, or get a deposit from it, for at most 10 seconds. It was listed
  when the question was asked, and it still has to sign a live quote.
- While the index refuses reads, the same can happen for at most 90 seconds, to
  any question, and a newly listed seller can go unseen.
- Prices are not affected: every quote is still signed by the seller, and
  expired records are still dropped.
- Equal-sequence entries from different pages stay visible to the discovery
  state, so a forked listing is still detected.
- The shared reading is in memory only and ends with the process.
