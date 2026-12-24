# ADR 0035: Retry a renewing seller catalog in a short series

- Status: Proposed
- Date: 2026-12-20
- Owners: Gyblos maintainers

## Context

A seller can answer a catalog or presence request with `STALE` while its catalog
is being renewed: a catalog swap during the answer, or a readiness tick that has
not re-signed the catalog yet. The buyer used to wait one readiness tick (10
seconds) and retry once. Most renewals finish well inside that wait, but every
request that met the case paid the whole tick, even when the seller was ready
after a fraction of it.

## Decision

The buyer retries a seller whose catalog was renewing after the waits in
`BUYER_SELECTION.renewalWaitsMs`: 250, 750, 2000, 3000 and 4000 milliseconds.
Each wait is followed by a fresh selection, and the first valid offer ends the
series. The waits add up to one readiness tick, so the waiting time of a seller
that stays stale is unchanged. Each extra selection also spends its own network
time: the renewing seller is read again on a fresh connection (a catalog read,
and a presence read when the catalog read succeeds), and a quote round trip
follows when a candidate remains. The wall-clock bound is therefore the waits
plus those round trips, no longer the single tick alone. A renewing seller is
not cooled down, as before. The caller's cancellation is checked before and
after each wait, so a cancelled request starts no further selection.

A seller that renews one offer can re-sign at once a valid catalog without that
offer while the others keep serving, and list it again when its readiness check
ends. A seller that answered `STALE` earlier in the same selection call and now
serves a valid catalog without the requested model therefore stays in the
series: its snapshot is dropped and the next wait applies. A seller that never
answered `STALE` in the call is not waited for when its catalog omits the model,
as before.

The buyer's own two reads can also straddle a renewal: it reads the old catalog
and then the presence of the new one. No side answers `STALE`; the buyer finds
that the presence does not match the catalog it holds. That mismatch is treated
as a renewal too, with the same waits and no cooldown. It gives a seller nothing
new, since it can already answer `STALE` as often as it likes.

The index has the same gap. It clears a seller's presence when it accepts a new
catalog, and lists the seller again when the matching presence arrives in a
second request. The wait for this gap belongs to the request, not to one
selection. Discovery only reports that a complete index read did not list the
pinned seller, or one of the configured sellers when none is pinned, or that it
listed nobody for the model when open discovery may use any seller. When the
request is then about to be refused, because no seller can be used or because a
pinned seller has no listed price yet, it waits `BUYER_DISCOVERY.renewalWaitMs`
(1 second) and selects once more. The wait runs outside the router's selection
queue and the free admission turn, so other questions are served meanwhile. A
buyer without a channel policy serves one question at a time, and closing a
channel needs an idle buyer; both answer busy until the request ends.

The gap measured 13 to 46 milliseconds on loopback. In production it adds one
round trip between seller and index and one index write, which have not been
measured; one second leaves room for both. The second read uses another page
size, because the index caches each distinct answer for 10 seconds, and has a
3-second deadline. If it fails, the first refusal stands and the request reads
the index no more.

The gap can also hide the model before any selection. A buyer that serves the
models of the network reads their names first, and a name missing from that list
was refused with a 404 without looking for a seller. The buyer now waits until
`BUYER_DISCOVERY.renewalWaitMs` after the reading that lacked the name, reads
the sellers of that model with the second page size and deadline, and tries the
name once more. The list of names has one address, so another page size cannot
avoid its cached answer; the sellers of one model can. The result belongs to
that reading of the list: a name is looked up once, requests share the wait, and
`MODEL_LOOKUP.maxReads` index reads are made at most until the next reading. A
name with a provider prefix, a suffix or a variant can use several of them, the
plain name first.

Two refusals reach the request in another form, and both wait the same way:

- A paid attempt whose first quote expired asks the same seller for a new one
  after the channel is funded. That selection runs inside the attempt, so the
  wait does too, and the seller stays reserved for that question meanwhile. The
  question is still sent at most once, to that seller only.
- Paid Auto reports why the last listed seller was skipped (the question does
  not fit its context or the budget) instead of the empty selection that
  followed. That error carries the empty selection as its cause, and only then
  does it wait. If nobody appears, the buyer gets the same error as before.

## Consequences

- A request that finds a usable seller, with its price when one is needed, reads
  the index once and never waits for the index gap. The same holds for a request
  that waits for a busy seller while another configured seller is missing.
- A request for a seller that is really offline is refused about one second
  later than before, plus the second selection, whose index reads take at most 3
  seconds each. The missing seller does not have to be new to the buyer: one it
  last saw too long ago is in the same position.
- A name that nobody offers is refused about one second later than before, plus
  the index reads, once for each reading of the list. Meanwhile it holds one of
  the HTTP requests the buyer serves at once. A name past the limit is refused
  at once, so a client that sends many wrong names can use up the lookups of
  that reading, and a hidden model then gets the 404 it got before.
- A read that missed a seller counts for the whole request. A later refusal for
  another reason, such as price, can still wait the second once.
- The second read is best effort. Its answer is cached too, so a buyer whose
  second read follows another buyer's within 10 seconds can get the gap again.
- Waiting inside each selection was rejected: a request whose usable seller was
  busy waited a second for an unrelated offline one, and that wait blocked the
  other requests in the selection queue.
- When a seller's catalog or presence read answers `STALE` and the seller is
  ready by the first retry, the request waits 250 milliseconds plus that retry's
  round trips instead of 10 seconds.
- A seller that keeps omitting the requested model after its renewal gets the
  whole series, 10 seconds of waits in total, where the old single retry gave it
  one 10-second wait. A model it dropped for good fails after those waits, as it
  did after the old wait.
- A selection call runs at most seven attempts: the first, the immediate retry
  that already existed on develop (only when a seller was marked stale and none
  was renewing), and up to five after the renewal waits. A seller whose catalog
  is renewing from the first attempt gets at most six, since the immediate retry
  is skipped. Callers can run more than one selection call for a request: open
  discovery runs another after the configured sellers fail, and the auto-quote
  loop runs at most `BUYER_SELECTION.maxSellers`. These bounds apply to each
  selection call, not to the request.
- Every seller an attempt reads has its identity checked again. A renewing
  seller is read again on a fresh connection. A seller read earlier in the call
  reuses its current record, and the connection that quotes it still verifies
  the signed catalog.
- A successful quote is recorded as a success when it arrives. If that winner is
  then dropped (expired or identity mismatch) and the call runs another attempt,
  either the immediate retry or a renewal wait, the same seller can be quoted
  again. One call can then record up to seven successes for that seller, and
  more across calls; those counts feed seller reputation
  (`packages/core/src/seller-selection-weight.ts`). Selection still verifies
  every quote. Removing this inflation is a known follow-up for a separate
  change.
- Because renewing sellers are never cooled down, a seller that stays stale
  keeps getting the full series on each request until it renews.
- The buyer's selection tests now pin this series, not one retry. All but one
  inject the waits and assert the schedule without sleeping; one runs the
  default timer for its first 250 millisecond wait.
- A single immediate retry was rejected: a seller still warming up would fail
  requests that succeed today once its tick arrives. One fixed short wait was
  rejected for the same reason.
