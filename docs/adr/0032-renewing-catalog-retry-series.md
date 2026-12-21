# ADR 0032: Retry a renewing seller catalog in a short series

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
time on connect, catalog, presence and quote round trips, so the wall-clock
bound is the waits plus those round trips, and no longer the single tick alone.
A renewing seller is not cooled down, as before. The caller's cancellation is
checked before and after each wait, so a cancelled request starts no further
selection.

## Consequences

- A catalog swap during an answer costs 250 milliseconds instead of 10 seconds.
- A selection call runs at most seven attempts: the first, the immediate retry
  that already existed on develop (only when a seller was marked stale and none
  was renewing), and up to five after the renewal waits. A seller whose catalog
  is renewing from the first attempt gets at most six: the first and five waits,
  since the immediate retry is skipped. Each attempt checks the seller's
  identity again. A renewing seller is read again on a fresh connection, with a
  fresh catalog and presence read. A seller read earlier in the call reuses its
  current record, and the connection that quotes it still verifies the signed
  catalog.
- Callers can run selection more than once for one request: open discovery runs
  another selection after the configured sellers fail, and the auto-quote loop
  runs another after each preflight skip, and runs at most
  `BUYER_SELECTION.maxSellers` selections. The bounds above apply to each
  selection call, not to the request.
- A successful quote is recorded as a success when it arrives. If that winner is
  then dropped (expired or identity mismatch) while another seller is still
  renewing, the series runs again and can quote the same seller in each later
  attempt. Within one call a seller is quoted at most once per attempt, so it
  can record up to seven successes, and more across calls. Those counts feed
  seller reputation (`packages/core/src/seller-selection-weight.ts`). Selection
  still verifies every quote; removing this inflation is a known follow-up for a
  separate change.
- Because renewing sellers are never cooled down, a seller that stays stale
  keeps getting the full series on each request until it renews.
- The buyer's selection tests now pin this series, not one retry. Waits are
  injected, so the tests assert the schedule without sleeping.
- A single immediate retry was rejected: a seller still warming up would fail
  requests that succeed today once its tick arrives. One fixed short wait was
  rejected for the same reason.
