# ADR 0103: Optional per-model pricing for reported cache reads

- Status: Accepted
- Date: 2026-12-29
- Owners: Gyblos maintainers

## Context

[Local measurements](0081-measure-cached-input-locally.md) established how to
read each engine's counter. A seller may offer some of the savings to buyers.
Two requests with a common prefix can reach different replicas, and even one
replica can evict the prefix between requests. The buyer can recount tokens for
a pinned model but cannot inspect the seller's cache.

## Decision

Keep the public catalog at two rates, input and output. An offer can quote a
private cache read rate only when the buyer requests `cache_usage_v1` and the
seller confirms it in the signed offer. The buyer can set a separate read
ceiling. Use the regular input rate when the read rate is absent. A quoted zero
is a free read. An older peer that omits the option keeps the original price and
usage shapes.

- Bound the read rate between zero and the regular input rate. Apply protocol
  fees and coupons to the read rate too. Respect the buyer's ceilings and check
  any increase in effective price, including a removed discount.
- Reserve for a cold request. Count reported reads once as a subset of input.
  Charge ordinary input for the rest, add output and round the combined amount
  up once. A missing measurement on a completed response earns no discount.
  Reject a count outside the input total or sent without agreement.
- On a channel, approved prefixes use the lowest possible input charge and
  verified output. The sealed terminal binds the final usage. If generation
  fails first, only approved amounts are collectible. If a priced answer is cut
  before the engine reports reads, apply the quoted read price to the whole
  input. This billing convention also applies to welcome credit.
- Bind the private rate and any reported count to a paid receipt when one can be
  produced. Negotiated welcome uses and reservations bind the effective read
  price. The credit service verifies the matching report with the
  [negotiated signing domains](../../packages/protocol/SPEC.md#control-contracts-and-iroh-runtime).

## Consequences

The seller's measurement determines the discount on a completed response.
Neither a repeated prefix nor a signature proves physical reuse. Existing
catalog readers and payment channels keep their contracts. Upgrade the credit
service before enabling negotiated credit reports. See the
[billing example](../payment-sessions.md#cache-reads) and
[compatibility checks](../network-compatibility-cache.md).
