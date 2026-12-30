# Network compatibility plan

The first supported build establishes a floor for subsequent releases. Keep the
ability to buy a model under its original contract while a seller offers that
contract. A seller can change availability, publish new prices or require a
newer profile for a new product. Clients still need to understand the actual
terms they accept. A change in payment mode always needs authorization.

This is an engineering checklist. A checked item has the evidence linked beside
it. Check later items only after the corresponding test or release evidence
exists. Update the owning row, verification instructions and remaining limits in
the same change. Keep dated release evidence in the release record. Publication,
migrations and changes to real funds need separate approval.

## Delivery order

Work on steps 2, 3 and 4 can proceed in parallel once step 1 is available. Step
5 combines those contracts before the first supported binary ships. Steps 6
through 8 can follow the first release. Keep unverified features disabled. A
working older contract remains available throughout an upgrade.

| Step | Scope and owner                                                                                            | Completion evidence                                   |
| ---- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 1    | Protocol and buyer. Verify the full catalog, select a compatible listing and bind the choice to the quote. | [Profile checks](#profile-checks)                     |
| 2    | Protocol and engines. Freeze usage semantics for known zero, missing and positive cache reads.             | [Usage and prices](#usage-and-prices)                 |
| 3    | Node and discovery. Separate model capacity, seller capacity and the payment window.                       | [Seller policy](#seller-policy)                       |
| 4    | Credits, receipts and client APIs. Freeze external formats and recovery requirements.                      | [Services and integrators](#services-and-integrators) |
| 5    | Release engineering. Certify packaged peers in both directions and rehearse a coordinated upgrade.         | [First supported release](#first-supported-release)   |
| 6    | Payments. Add concurrent inference on one channel under an explicit contract.                              | [Concurrency](#concurrency)                           |
| 7    | Node and transport. Verify HTTPS, Iroh and combined sellers.                                               | [Transports](#transports)                             |
| 8    | Gateway. Exercise shared buyers, billing, metrics and paid seller onboarding.                              | [Managed buyers](#managed-buyers)                     |

### Profile checks

- [x] Bind all names, including unknown names, to the signed catalog. Leave
      existing bytes intact when the list is absent. Check the original and
      extended [golden digests](../tests/control-vectors.test.ts).
- [x] Select the shared profile for free and priced offers. Reject malformed
      arrays, missing or injected choices, altered quotes and incompatible
      pinned sellers before dispatch. See
      [control tests](../tests/control-model-profiles.test.ts). Refresh a
      remembered seller when it restores compatibility. Check the
      [catalog refresh](../tests/model-verifier-quotes.test.ts) in both
      directions between implicit and explicit base support.
- [x] Exercise the [verifier](../tests/model-verifier-quotes.test.ts),
      [probe](../tests/seller-probe.test.ts) and
      [CLI](../tests/buyer-sellers-cli.test.ts) with mixed listings. Keep the
      complete public record for verification.
- [x] Verify
      [Desktop paid offer invalidation](../tests/desktop-network-catalog-profiles.test.ts)
      on a newly incompatible listing across browsing and search, including a
      renewal already in flight. Remove the
      [retained menu row](../tests/desktop-catalog-shown.test.ts) on verified
      exclusion while preserving the behavior for missing reads. Confirm a
      sibling listing or a changed price cannot restore the original offer ID.
      Restore it only when the original terms are available again.
- [x] Publish through the
      [in-process discovery index](../tests/discovery-index-client.test.ts)
      using memory and SQLite-backed D1. Compare compatible models with direct
      discovery. Verify presence renewal, withdrawal and expiry.

See [ADR 0093](adr/0093-model-execution-profiles.md). The built-in seller omits
the list. This is a reader-first rollout. Only the base contract can execute. A
later profile needs explicit selection and tests before use.

### Usage and prices

Use the [cache compatibility checks](network-compatibility-cache.md) for the
wire vectors, engine setup and rollout order.

- [x] Distinguish an unknown count from measured zero and positive reads in
      [free requests](../tests/inference-pipeline.test.ts),
      [paid responses](../tests/batch-cache-price.test.ts),
      [streams and cancellations](../tests/session-blocks-cache.test.ts) and
      [welcome credits](../tests/free-credits-cache.test.ts). The buyer checks
      that reads fall within the input total and verifies the charge. It relies
      on the engine for evidence of physical reuse.
- [x] Keep two prices in the public catalog. Extend the result only when both
      peers agree to `cache_usage_v1`. Verify that the request digest binds the
      ceiling and the [signed quote](../tests/control-cache-vectors.test.ts)
      binds the option and rates.
      [Signed receipts](../tests/paid-cache-receipts.test.ts) bind reported
      usage when peers exchange them. Welcome credits use a private signed
      report. The protocol does not require an independent signature on each
      token or answer. A channel approval authorizes the cumulative amount.
- [x] Check [integer pricing](../tests/cached-pricing.test.ts) and
      [renewal ceilings](../tests/buyer-price-consent.test.ts). Reserve for a
      cache miss. Charge the input rate when the read rate is absent and zero
      for measured reads at an explicit zero rate. Round once after summing
      uncached input, cached input and output costs. Keep seller costs separate.
      Compare the
      [local engine counts and settlement](../tests/lab/cache-policy-local.ts)
      with the buyer's calculation.

### Seller policy

Follow the [seller policy checks](network-compatibility-seller.md) for model
limits, credit eligibility and the optional signed declaration.

- [x] Enforce [model and seller limits](../tests/seller-offer-capacity.test.ts)
      independently. Availability depends on free slots. Each payment channel
      still handles one request at a time. Verify that
      [earlier readers](../tests/discovery-index-seller-policy.test.ts) retain
      the original catalog and that a
      [duplicate publication](../tests/discovery-index-atomic.test.ts) cannot
      replace the accepted policy. Keep one-model and 64-model catalogs within
      the [D1 parameter limits](../tests/d1-load.test.ts).
- [x] Check [per-model credit budgets](../tests/seller-offer-promotion.test.ts)
      across concurrent reservations and restart. Require explicit opt-in and a
      positive daily budget for each eligible model. Publish limits and
      eligibility in a separate signed declaration. Keep budgets, running totals
      and upstream credentials private.

### Services and integrators

Use the [service and client checks](network-compatibility-services.md) to replay
the original exchanges and compare reports before and after recovery.

- [x] Preserve [API routes and errors](../tests/buyer-api-vectors.test.ts) and
      [existing key formats, limits and holds](../tests/buyer-client-compatibility.test.ts).
      Compare tool calls, event order, usage and disconnects for Chat
      Completions, Responses and Anthropic Messages. Readers of Chat Completions
      and Anthropic Messages must accept missing cache details. Responses always
      reports a count, with zero when the engine supplied no measurement.
      Version later changes to the meaning of a usage field.
- [x] Replay
      [credit reservations and reports](../tests/free-credit-compatibility.test.ts)
      against retained local state after a lost reply. Keep a single charge or a
      pending hold. Never convert a promotional failure to a wallet charge.
      Verify [pending receipt retries](../tests/receipt-uploader.test.ts) and
      [collector deduplication](../tests/metrics-collector.test.ts).
- [x] Compare [per-request evidence](../tests/lab/service-evidence.test.ts) for
      cancellations, elapsed time, measured cache reads and verified amounts.
      Count each request once and report open deposits separately. Exclude
      content, credentials and wallet addresses. Check
      [local settlement and refund](../tests/lab/service-apis-local.ts)
      independently of receipt agreement.

These checks use source builds, local services and synthetic balances. The
[release matrix](#release-matrix), platform checks and service rollout remain
open for packaged peers and deployed services.

### First supported release

- [ ] Identify existing installations, unsettled channels, undistributed
      deposits, unreported reservations and pending claims before retiring a
      previous format. Preserve identities, API keys, profiles and journals.
      Keep a compatible recovery path until every outstanding obligation is
      reconciled. An uncertain payment remains isolated to its seller.
- [ ] Update readers and service contracts first. Roll out to one controlled
      seller, verify direct and indexed discovery, then expand. If a check
      fails, stop new openings on the affected profile. Keep settlement,
      recovery and refund paths available. Never overwrite a newer journal with
      an earlier snapshot.
- [ ] Archive the signed installers, CLI, buyer and seller artifacts, dependency
      pins and synthetic vectors of the supported release. For the first run
      test the candidate with a synthetic future peer. In later CI use immutable
      released artifacts. A historical build compiled against current
      dependencies is supplementary evidence.
- [ ] Run the [release matrix](#release-matrix) before onboarding external
      sellers. Verify packaged CLI and Desktop on supported systems, including
      restart during an open channel. Attach results to the reviewed release
      head. No skipped native test counts as evidence.

### Concurrency

- [ ] Require explicit agreement on the channel profile before opening. Keep the
      sequential path. Pin the channel terms and bind each request to its own
      identity, reservation and verified usage. Reuse a deposit across requests.
      Only signed verified consumption is collectible.
- [ ] Run bursts of 1, 2, 8, 16 and 32 real requests where the seller permits.
      Measure higher limits separately with controlled workloads. Compare direct
      and network throughput, first token and completion latency. Cancel one
      request, stop an engine and restart each side. Verify other users continue
      and uncertain amounts stay recoverable.

### Transports

- [ ] Verify Iroh only, HTTPS only and dual sellers with a direct buyer and with
      the Gateway. Check the authenticated identity, quote, channel and receipt
      across interruption. A lost response after dispatch triggers
      reconciliation. Never repeat generation to downgrade or change transport.
- [ ] Exercise vLLM, Ollama and an OpenAI-compatible upstream with synthetic
      inputs. Record actual model and hardware limits, token accounting and
      streaming behavior separately for each engine.

### Managed buyers

- [ ] Use the same network contracts as direct buyers. Test sign-in, key
      creation, revocation, shared buyer isolation and per-request credits.
      Simulate separately priced routes and upstream credentials owned by the
      caller. Reconcile the buyer ledger with signed seller usage.
- [ ] Rehearse a paid seller benchmark with a local validator, synthetic
      balances, a real inference engine and a configured spend cap. Include
      settlement, receipt recovery and a balance check after restart. A local
      rehearsal cannot establish live payment readiness.

## Release matrix

| Buyer                   | Seller or service     | Required result                                                                                   |
| ----------------------- | --------------------- | ------------------------------------------------------------------------------------------------- |
| First supported         | Candidate             | Base model remains usable with a future sibling and a future optional profile.                    |
| Candidate               | First supported       | Original request, quote, terminal, price and receipt formats stay valid.                          |
| Previous release        | Candidate and reverse | An active channel keeps its identifier, amount and terms after either side restarts.              |
| Candidate               | Candidate             | Use only the selected profile. A missed response never causes a second execution.                 |
| Unsupported requirement | Any                   | Refuse before inference, deposit or credit reservation. Keep other compatible listings available. |

Run each applicable row with free, priced and promotional offers, directly and
through discovery. Test both streaming and non-streaming requests. Verify
extension ordering, failed signature, request and catalog digest mismatch,
credit exhaustion, engine failure and cancellation. Keep raw logs, private
identities and funded wallets outside the repository.

Targeted profile regression checks, from an isolated checkout with temporary
buyer and lab homes, use the pinned toolchain from [AGENTS.md](../AGENTS.md).

```sh
node --import tsx --test tests/discovery-index-client.test.ts tests/control-model-profiles.test.ts tests/control-vectors.test.ts tests/control-public-v2.test.ts tests/buyer-sellers-cli.test.ts tests/desktop-network-catalog-profiles.test.ts tests/desktop-catalog-shown.test.ts tests/model-verifier-quotes.test.ts tests/seller-probe.test.ts
```

### Beta 21 source rehearsal

Run the [four buyer and seller combinations](../tests/lab/channel-beta21.ts) in
an isolated checkout with temporary buyer and lab homes, native Iroh loopback
and the local Git object for `v0.1.0-beta.21`
(`18d19e05e4e56319cb775ca4d3bf9fa6c7f0031a`).

```sh
node --import tsx --test tests/lab/channel-beta21.ts
```

- A local discovery index carries a signed catalog with a future profile and a
  future-only sibling. Check selection, cache price, signature and digest
  binding. Only two candidate peers may negotiate a signed window.
- Direct free and promotional calls exercise the original framed responses and
  streaming events with a synthetic engine. Use the local credit Worker with
  SQLite to check an empty balance, one reservation, one report and the actual
  charge in three cases. Check omitted cache usage, measured cache at the
  regular rate and measured cache at a zero rate in both response modes.
- Priced calls use native Iroh on `gyblos/session/6`. Keep one synthetic deposit
  across a complete response and a stream. Restart both endpoints on the
  candidate using their existing identities and journals, check the channel
  identifier, terms and approved amount, then stream again and reconcile the
  final charge and refund.

The rehearsal compiles pinned package sources with the checkout's installed
dependencies. It does not certify distributed binaries, simulate a crash during
generation, contact a live service or settle on a blockchain. Keep the packaged
release checks above open until they run on the actual artifacts.
