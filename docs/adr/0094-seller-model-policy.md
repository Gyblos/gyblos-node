# ADR 0094: Per-model seller limits and credit budgets

- Status: Proposed
- Date: 2026-12-29
- Owners: Gyblos maintainers

## Context

A seller may share one GPU across several offers or run each model on a
different engine. A single capacity setting cannot describe both. A seller
designated for welcome credits may also want to sponsor only one of its models.
Existing readers reject additional fields in signed v2 records.

## Decision

Enforce both the model and seller ceilings on every generation. Limit the
default pool to 16 even when the seller lists more models. A request that needs
the last place on a model waits for its cancelled check to finish, including
when a sibling already took the check's shared slot. Keep the existing buyer and
channel limits. Sign an optional declaration for each exact catalog and expose
it on request. It contains the two ceilings and a credit eligibility flag by
catalog position. The declaration grants no authority to spend or reserve a
slot.

Require a positive, private UTC daily budget for each participating priced
offer, in addition to the existing campaign controls. Check the grant with the
pinned grant key, then persist the seller's own maximum for the request under a
lock before contacting the credits service. The maximum that the buyer signed is
not used, because the buyer chooses it. Return the amount only when the service
definitely refused the reservation, and its unused part when the service
accepted the usage report, always within the same UTC day. Keep it after any
uncertain result. A process restart then needs no remote reconciliation to bound
the seller's exposure.

## Consequences

Older buyers keep their signed catalog and presence. An older index can ignore
the optional header. Buyers requesting the new response need a supporting index.
Sellers must configure each sponsored offer explicitly and preserve their
private accounting file across restarts. Uncertain results can exhaust the local
budget early. Replacing the grant key needs a seller release. The credit service
continues to account for each buyer's actual balance.

See [seller compatibility](../network-compatibility-seller.md) and
[the protocol](../../packages/protocol/SPEC.md#seller-policy-declaration-v1).
