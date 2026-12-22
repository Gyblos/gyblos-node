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

- With a limit configured, a request takes one slot from the seller before it
  touches the payment journal, the free caps or the welcome credit. Free, paid
  and credit requests share the slots. A slot returns when the engine call
  settles, not when the request returns, so a buyer that cancels and asks again
  cannot put more calls on the engine than the limit.
- An `EXECUTE` that finds its offer busy or the seller full is refused with
  `PAYMENT_SESSION_REQUEST_DECLINED`, not `BUSY`. Released buyers already check
  that code against the channel and free their reservation. Quotes, `PREPARE`
  and a paid call that finds the turn taken still answer `BUSY`. There is no
  waiting queue: a waiting request would hold a transport place that approvals
  need.
- With more than one slot, paid calls take one turn per buyer instead of one
  turn for the seller. Openings take turns across buyers, because each one
  checks the fee payer's balance before it spends from it; a waiting opening
  moves no money. Openings, running or waiting, use at most half of the paid
  operations, so answers and approvals keep the other half; one more is refused
  with `BUSY`. `PREPARE` does not wait for them: every request prepares first,
  and it would delay buyers that already have a channel.
- With more than one slot, an offer's readiness check runs beside the answers
  and takes a place on that offer. A failed request starts a check instead of
  taking the offer down; the offer leaves only if the check fails. One check
  runs at a time, and failures start at most one per readiness tick.
- With a limit configured, a full seller stays in the catalog and in the index
  and refuses at the quote. Withdrawing it at each busy moment would also make
  the catalog of every other buyer stale.
- `[limits] max_concurrent_requests` sets the limit, from 1 to 16, the most
  payment sessions a seller keeps open. Above one, the seller gets two transport
  operations and, unless the file sets it, four connections per request, the
  same proportions as before. The derived global request budget covers those
  connections even above its file ceiling, which guards against typing errors.
- The catalog lists the offers whose own observation is valid now. Its
  generation moves only when that list or one of its observations changes, so an
  answer on one offer never makes a signed catalog stale.
- A free ledger place counts a buyer once for the day and is held until the
  request ends. It bounds requests in progress; the slots bound engine calls.

## Consequences

- With no limit configured there are no slots: only a running engine or a
  readiness check makes an offer busy, and readiness, the global paid turn and
  publishing behave as before. The catalog is then busy only when every listed
  offer is, or, with none listed, while one is checking.
- A limit of one keeps the global paid turn and the renewal between answers, but
  all offers share the one slot and the seller stays listed while it answers.
- A readiness check takes a slot like a request, so the engine never gets more
  calls than the limit. An offer that finds no slot for its check takes the next
  one that frees.
- An opening on a slow chain delays the openings behind it. Other paid calls
  keep half of the operations and are refused only when those are taken too.
- Receipts of answers that finish together are written one after another, and
  each may wait for the others.
- An engine that ignores cancellation keeps its slot until it finishes.
