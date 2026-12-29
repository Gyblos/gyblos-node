# Phase 3 seller policy

This checklist covers sellers with several models, existing v2 readers and
readers that explicitly request a signed policy. See
[ADR 0094](adr/0094-seller-model-policy.md) and
[the seller settings](configuration.md#seller-limits).

## Compatibility checklist

- [x] Enforce the configured model ceiling and the shared seller ceiling for
      free, welcome-credit and paid generations. A model can be full while its
      sibling still answers. Older buyers continue to read all signed catalog
      entries when a seller declares a ceiling of 1,024. An advertised ceiling
      describes configured capacity. Admission also depends on free slots,
      readiness and the other request limits. The payment channel still
      processes one request at a time.
- [x] Require explicit credit eligibility and a positive private daily budget
      per priced model alongside existing campaign controls. A sibling with no
      opt-in remains ineligible. Count the full signed maximum under a lock
      before the service call, including across restarts. Expose only the
      ceilings and eligibility. Keep budgets, local totals and upstream
      credentials private.

## Evidence and limits

| Check                                                                          | Evidence                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model limits, shared slots and release after saturation                        | [Config and bounds](../tests/seller-offer-capacity.test.ts), [mixed seller](../tests/seller-offers-several.test.ts), [status](../tests/seller-offer-status.test.ts), [engine limits](../tests/node-doctor-engine-limit.test.ts)     |
| Campaign isolation, restart, concurrent reservations, UTC rollover and failure | [Private budget tests](../tests/seller-offer-promotion.test.ts) and [credit execution](free-credits.md#seller-execution)                                                                                                            |
| Catalog binding, larger ceilings, optional proof failure and old page format   | [Memory and SQLite index cases](../tests/discovery-index-seller-policy.test.ts), [independent Ed25519 vector](../tests/seller-policy-vector.test.ts) and [wire contract](../packages/protocol/SPEC.md#seller-policy-declaration-v1) |
| Engines, local credits Worker and finalized local channel                      | [Reproduction and teardown](../tests/lab/seller-offers-local.md) and [assertions](../tests/lab/seller-offers-local.ts)                                                                                                              |

## Worked example

With 17 models at the default of one request each, a seller can run 16
generations. One must wait. A model set to five requests needs at least 15
connections when no other models are present. The
[ceiling tests](../tests/seller-capacity.test.ts) cover the shared pool.
[Renewal tests](../tests/seller-generation-holds.test.ts) hold a cancelled check
open to verify that the next generation waits for that model.

In the loopback fixture, choose one slot for Ollama, two for llama.cpp and two
for the seller. Each simultaneous request can generate ten output tokens. An
eligible promotion in this example costs 16 microdollars. For two sequential
paid answers of 34 UTF-8 bytes each at ten synthetic units per byte, the signed
approvals are 340 and 680 cumulative units. The validator finalizes a refund of
1,000,000 − 680 = 999,320 units. The example channel opened in 550 ms. Text
lengths, charges and timing can vary.

These checks use synthetic identities, a private ledger and an in-process index.
They establish no public network, production eligibility, provider pricing or
live payment result. The index uses the
[optional policy migration](discovery-index.md#seller-policy-declarations).
