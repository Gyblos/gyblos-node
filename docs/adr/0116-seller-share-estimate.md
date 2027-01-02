# ADR 0116: Estimate the seller share at each channel checkpoint

- Status: Proposed
- Date: 2026-12-31
- Owners: Gyblos maintainers

## Context

[ADR 0105](0105-hosted-model-economics.md) estimates a seller's revenue by
subtracting the treasury fee from each charge. The payment program floors the
seller and treasury amounts separately. The remaining atom, when present, goes
to the program. Subtracting only the fee assigns this atom to the seller.

## Decision

For the private estimate, use the change in `settlementShares().sellerAtomic`
between the start and end of the interval belonging to this request. For
windowed delivery, sum these changes over each of its checkpoints. Other
requests can advance the channel between checkpoints. The receipt still uses the
change in the treasury share. No bill, approval, split or transfer changes.

## Consequences

Two consecutive charges of 34 atoms at the current split contribute 32 and 33
atoms to the estimate. The seller receives 65 if the channel settles at 68. A
bill pending approval can still overstate revenue. Existing estimates expire
with their seven-day reporting window. Historical rows cannot be recomputed from
daily totals.

The [regression test](../../tests/offer-profit.test.ts) exercises the first two
increments. The
[validator check](../../tests/lab/gateway-hosted-reconciliation.ts) compares ten
approvals to a token transfer and a separate cost calculation.
