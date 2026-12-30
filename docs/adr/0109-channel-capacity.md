# ADR 0109: Separate generation capacity from payment and transport windows

- Status: Proposed
- Date: 2026-12-28
- Owners: Gyblos maintainers
- Scope: Seller settings, experimental pool and local payment adapter.

## Context

A seller may have multiple replicas behind one inference endpoint. Its compute
capacity does not establish the size of a signed window or the number of
simultaneous connections. A cold opening must have one owner even when many
callers wait for it.

## Decision

Allow an explicit generation ceiling of 1 through 500. Preserve defaults and
independent connection, control and session limits. Cap control operations
at 32. For opt-in session/7, validate a signed width from 2 through 500. Bound
simultaneous paid operations separately by seller capacity. Preserve existing
signing domains, old profile selection and transport quotas. Only advertise this
profile when the seller opts in. Keep the existing sequential profiles for
buyers that have not negotiated a window.

The buyer starts with two routing turns. After checking the signed profile
against an open channel, use the largest negotiated manager width for local
scheduling. Enforce the actual window per seller and the deposit per request.
Keep a durable root until all children drain. Require ownership of every
outstanding hold. An owned open intent with no holds, no pending operation and
no recovery obligation can accept a waiter between dispatches.

Keep the default opening queue at 128. A proposed block window can reserve up to
499 waiting positions behind the sole opener. It grants no execution rights.
Keep the default HTTP caps of 16 per key and 32 overall. Only a verified wider
window can raise those limits to its width per key and that width plus 16
overall. Rotate waiting keys, preserve the byte budgets and reserve ledger space
for execution digests before accepting each hold.

Advance the FIFO at signed dispatch, including before the first token. Once the
owner has dispatched, issue queued leases in arrival order up to the negotiated
capacity. Apply the same preparation limit to queued starts and new arrivals,
even after the queue empties. At most half the pending-operation budget,
currently 16, can prepare at once. This leaves room for journal and control work
while a sibling waits on an independent reservation. Recheck ownership,
cancellation and the offer deadline per waiter. Refill the window at dispatch or
departure. A new cold opening still has exactly one owner. Serialize seller
reservations with checkpoint writes. A live buyer approval defers new holds
until ACK or transport termination. The persistent record still fences uncertain
work. Never clear an ambiguous payment to free a slot.

Allow up to 500 local adapter holds in explicit windows. Retain live entries
during compaction. Check serialized size before publishing an extra hold. Keep
the journal byte ceiling and existing single financial writer. Fold older
terminal entries in acceptance order, retaining the latest accepted proof even
when a burst drains without any new hold.

Coalesce matching live starts in the buyer. Share a final answer only while the
original operation exists. An identical reservation grants one execution. Reject
duplicate remote execution before replacing a stop handle. Persist financial
evidence only. Recheck journal ownership and writability before asking for a
signature, including recovery after an interrupted publication.

## Consequences

Increasing a seller setting alone cannot enable 500 paid streams. A wider
negotiated profile requires interoperability, sustained load, recovery and
balance evidence. HTTP retains its bounded queue and per-key limits. Track these
constraints in [channel acceptance](../channel-acceptance.md).
