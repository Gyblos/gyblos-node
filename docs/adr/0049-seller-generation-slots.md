# ADR 0049: Hold a seller-wide slot until the engine stops

- Status: Accepted
- Date: 2026-12-22
- Owners: Gyblos maintainers

## Context

A seller served one request at a time because several parts each assumed it. A
paid offer became busy only when its engine started, one global turn covered
every paid call of every buyer, one failed request took the whole offer down,
and an offer renewed its observation only when nothing was running. An engine
that batches requests, such as vLLM, sat mostly idle (#1103).

## Decision

- A request takes one slot from the seller before it touches the payment
  journal, the free caps or the welcome credit. With a limit configured, free,
  paid and credit requests of every offer share that many slots. With none, each
  offer has one slot of its own. A slot returns when the engine call settles,
  not when the request returns, so a buyer that cancels and asks again cannot
  put more calls on the engine than the limit.
- An `EXECUTE` that finds its offer busy or the seller full is refused with
  `PAID_EXECUTION_BUSY`, the code of a question that has to wait for its turn
  ([ADR 0054](0054-seller-turn-covers-the-answer.md)). The buyer checks it
  against the channel, frees its reservation and waits. There is no waiting
  queue in the seller: a waiting request would hold a transport place. The buyer
  asks again instead, and only when no other seller can answer
  ([payment sessions](../payment-sessions.md#when-the-selected-seller-is-busy)).
- With more than one slot, paid calls take one turn per buyer instead of one
  turn for the seller. Openings of different buyers run at the same time, beside
  the answers, and the check of the fee payer's balance counts all of them. They
  use at most half of the paid operations; one more is refused with `BUSY` and
  its buyer hands the same deposit over again. Answers, approvals and every
  other paid call share the rest, and none of it is set aside for approvals.
  `PREPARE` does not wait for them: every request prepares first, and it would
  delay buyers that already have a channel.
- An offer's readiness check takes a slot too, so the engine never gets more
  calls than the limit. While the previous check is valid, a request that finds
  no other slot takes that one: the check is cancelled, and the request starts
  when the engine has ended it. With more than one slot, checks run beside the
  answers, and a failed request starts a check instead of taking the offer down;
  the offer leaves only if the check fails. Each offer runs one check at a time,
  and failures start at most one per readiness tick.
- A full seller stays in the catalog and in the index and refuses at the quote.
  Its answers renew the observations that no check can renew meanwhile
  ([ADR 0055](0055-serving-during-an-engine-check.md)). Withdrawing it at each
  busy moment would also make the catalog of every other buyer stale.
- `[limits] max_concurrent_requests` sets the limit, from 1 to 16, the most
  payment sessions a seller keeps open. Above one, the seller gets two transport
  operations and, unless the file sets it, four connections per request. A file
  may lower them to three: a price, an answer and the notice that stops it. The
  derived global request budget covers those connections even above its file
  ceiling, which guards against typing errors. With no limit and several offers,
  the seller gets the same for one request per offer, and a global budget in the
  file caps the derived connections.
- The catalog lists the offers whose own observation is valid now. Its
  generation moves only when that list or one of its observations changes, so an
  answer on one offer never makes a signed catalog stale.
- A free ledger place counts a buyer once for the day and is held until the
  request ends. It bounds requests in progress; the slots bound engine calls.

## Consequences

- With no limit configured, a seller behaves like one with a limit: it stays
  listed while it answers, and a question waits only for its own offer. Offers
  that share one engine can send it one request each at the same time; a limit
  of one prevents it.
- The catalog is busy only while no offer is listed and one is answering or
  checking.
- A limit of one keeps the global paid turn and the renewal between answers, but
  all offers share the one slot and the seller stays listed while it answers.
- Once the previous check has ended, a running check keeps its slot, and its
  offer is out until the check passes. An offer that finds no slot for its check
  takes the next one that frees.
- An opening on a slow chain does not delay another one until half of the
  operations are openings. Other paid calls share the rest and are refused when
  it is taken.
- Receipts of answers that finish together are written one after another, and
  each may wait for the others.
- An engine that ignores cancellation keeps its slot until it finishes.
