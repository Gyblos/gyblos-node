# ADR 0118: A cancelled paid answer finishes and keeps its receipt

- Status: Proposed
- Date: 2027-01-02
- Owners: Gyblos maintainers
- Amends: [ADR 0107](0107-managed-approval-recovery.md), for what a customer
  cancellation does to a managed request

## Context

A customer who closed a paid stream left its seller blocked for every other
customer until a receipt arrived. The native buyer also stopped generating. It
writes a receipt only after the final verified block, so an answer cut in the
middle never had one and the hold stayed in review. Asking for the receipt
sooner cannot fix that. With open registration, one customer with the smallest
balance could keep a seller out of service.

## Decision

Once the buyer receives a managed request, the connector reads the answer to the
end, even if the customer leaves. The customer pays for the whole measured
answer, within the amount held. The merchant connector already worked this way
once the seller started.

A request cancelled before that point is not sent and costs nothing. Both
connectors remember in memory, for the last 4,096 requests, which ones they or
the buyer refused without charge. A receipt lookup with the same terms then
returns that proof, and the Worker releases the hold. A request ID that reaches
a connector more than once never has this proof.

A customer cancellation is not a payment in doubt while the answer can still be
running. The hold keeps its place in the capacity of the seller and does not
block it. The Worker asks for the receipt four times in the first 15 seconds,
then the sweep asks at most once a minute, after the calls that already block a
seller. Lookups have their own places in the connector and the bridge, so they
cannot displace a paid call. Without proof at the original 225-second deadline,
the seller is blocked as [ADR 0050](0050-payment-in-doubt-blocks-one-seller.md)
requires. After a customer leaves, a reply without proof also waits for that
deadline, because the Worker cannot tell it from the cancellation. Every other
lost outcome blocks the seller at once, as before.

An account can hold at most two places across sellers with requests that have
not reached their deadline, cancelled ones included.

## Consequences

A cancelled answer costs the same as a complete one. The console and the guides
must say so before the customer spends. Charging only the delivered part would
need the buyer to store evidence for a signed prefix, which ADR 0107 excludes.

Upgrade both connectors before the Worker. An older connector still cuts the
answer, and the seller is then blocked at the deadline. It also counts lookups
against its paid capacity. A connector or buyer that stops during the answer, or
that restarts before a lookup, can also leave the seller blocked. Give the
connector 225 seconds to stop so that open answers can finish.
