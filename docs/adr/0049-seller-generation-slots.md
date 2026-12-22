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
  journal, the free caps or the welcome credit. Free, paid and credit requests
  share the slots. A slot returns when the engine call settles, not when the
  request returns, so a buyer that cancels and asks again cannot put more calls
  on the engine than the limit.
- An `EXECUTE` that finds the seller full is refused with
  `PAYMENT_SESSION_REQUEST_DECLINED`, not `BUSY`. Released buyers already check
  that code against the channel and free their reservation. Quotes and `PREPARE`
  still answer `BUSY`. There is no waiting queue: a waiting request would hold a
  transport place that approvals need.
- With more than one slot, paid calls take one turn per buyer instead of one
  turn for the seller. Openings are not serialized: every request prepares
  first, so a queue behind an on-chain opening would delay buyers that already
  have a channel. If two openings race for the last SOL of the fee payer, the
  second fails through the existing opening checks and no deposit moves.
- With more than one slot, an offer's readiness check runs beside the answers
  and takes a place on that offer. A failed request starts a check instead of
  taking the offer down; the offer leaves only if the check fails. One check
  runs at a time, and failures start at most one per readiness tick.
- With more than one slot, a full seller stays in the catalog and in the index
  and refuses at the quote. Withdrawing it at each busy moment would also make
  the catalog of every other buyer stale.

## Consequences

- With no limit configured, or a limit of one, readiness, the global paid turn
  and publishing behave as before.
- A check does not count against the seller-wide slots, so a seller with several
  offers can run one check per offer beside its answers.
- An engine that ignores cancellation keeps its slot until it finishes.
