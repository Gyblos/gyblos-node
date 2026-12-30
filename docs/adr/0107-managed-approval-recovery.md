# ADR 0107: Recover a managed approval through the original delegated buyer

- Status: Proposed
- Date: 2026-12-29
- Owners: Gyblos maintainers

## Context

The Worker owns the customer balance. The delegated buyer authorizes the seller
on a cumulative payment channel. Losing an HTTP terminal can leave a valid
seller approval and an unresolved customer hold. Replaying the prompt can create
a second obligation. A cumulative channel balance alone cannot tell two
concurrent requests apart.

## Decision

Keep one Worker request ID through preflight, dispatch and recovery. The
delegated key reserves against the pinned offer. With its verified final
approval, commit the delegated ledger update and a minimal completion together
in the private key store. Include counts, finish reason, quote maximum and
approval data. Bind the request, seller, model, original requested ceiling and
all rates by digest. Keep an absent cached input rate distinct from zero. Never
store the answer, prompt, tool arguments or bearer in this record.

A failed last delivery can still have a verified terminal approval. Keep a
single-use in-memory proof with that local error only after verifying and
recounting the final reveal and starting delivery. Bind it to the delegated key,
both request digests, execution, seller and maximum. Consume the proof while
writing the ordinary minimal completion. A prefix, a hidden or malformed
terminal, an unrelated operation or an interrupted write provides no such
receipt. Preserve the delivery failure if saving the result fails. A process
loss before that durable write can still require manual reconciliation.

Allow a receipt-only GET on the same route. Require the active delegated
credential, the original binding and the pinned buyer. Validate the returned
amount, seller, capacity of the deposit and counts against the original Worker
purchase. Use the existing claim and balance transaction to post at most once.
Retain the delivery error in Activity even if the charge becomes known. Never
retry inference as recovery.

For a cancelled operation with a final `releaseUnsent` decision, commit a
private `managedReleases` entry in the same write as the ledger update. Bind it
to the original request and terms. Both the connector and the Worker must check
the full response on the authenticated lookup. A matching 422 proves a zero
charge. A timeout can also follow dispatch. In that case require the seller's
exact release proof against the original channel, expiry, request ID and
execution digest before recording a zero. A missing journal row, a status alone
or an error cannot prove release. Preserve approved consumption and keep unknown
outcomes in review.

Share the connector only with an explicit native capacity. The negotiated
session window, seller admission and available balances can all reduce it.
Deduplicate optional BYOK operations for each owner and API key before provider
dispatch. Provider billing stays separate from channel accounting.

## Consequences

Run one dedicated delegated ledger per native seller under a single Gateway
database. Keep aliases for that seller on the same ledger. The Worker counts
outstanding holds and adds the larger of the counts of subsequent captures and
releases since the oldest open hold in ledger sequence order. Include late
completions. With no open holds, retained history does not reduce admission.
Keep 128 approvals and 128 releases independently. Admit a new call only if both
histories can fit the pending completions. A full seller can resume as its
oldest holds resolve. The buyer reserves bytes for unfinished work before it
admits a key or a request. It refuses additional work under storage pressure and
preserves the retained receipts. Old key files with no completion collection
still load. A missing, disputed, stale or unreachable proof leaves a hold for
review. A failure before the durable completion can still require
reconciliation. Treat the completion as private evidence from the trusted buyer.
It neither proves settlement nor replaces a dual-signed public receipt. Never
downgrade a running buyer over a newer private ledger. Drain work and reconcile
before a version change.

The local tests exercise restart of the HTTP service and delegated key store,
out-of-order completion and a stalled hold at the retention bound. The channel
fixture stays alive. A lost volume, completions discarded by an older buyer,
full-host failure and external settlement still need operational checks. See
[managed acceptance](../channel-acceptance.md#managed-gateway).
