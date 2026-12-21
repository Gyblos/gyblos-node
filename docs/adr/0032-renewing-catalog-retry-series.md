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
series. The waits add up to one readiness tick, so a seller that stays stale
takes as long as before. A renewing seller is not cooled down, as before.

## Consequences

- A catalog swap during an answer costs 250 milliseconds instead of 10 seconds.
- A seller that stays stale for the whole series gets up to five more
  selections, each with a fresh connection and catalog read. The total time
  bound is unchanged.
- The buyer's selection tests now pin this series, not one retry. Waits are
  injected, so the tests assert the schedule without sleeping.
- A single immediate retry was rejected: a seller still warming up would fail
  requests that succeed today once its tick arrives. One fixed short wait was
  rejected for the same reason.
