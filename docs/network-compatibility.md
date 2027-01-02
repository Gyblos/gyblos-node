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
- [x] Run all nine combinations of beta 21, beta 22 and the candidate using
      [pinned sources](#released-source-rehearsal). A sequential channel
      survives a restart without replacing its terms. Keep the signed window
      disabled unless both participants agree.
- [x] Check the [macOS CLI journal readers](#packaged-cli-readers) on fresh
      copies written by beta 21 and candidate sources. Run both the public beta
      22 CLI and the local CLI against beta 21. Distinguish an available refund
      estimate from an uncertain amount. Verify byte-for-byte preservation.
- [x] Check the [packaged macOS Desktop buyer](#packaged-desktop-buyers) against
      beta 21 in both directions. Test the published beta 22 app and the local
      build separately. Use empty, active and uncertain pools. Verify that an
      outstanding channel still protects its deposit after restart.
- [ ] Run the [release matrix](#release-matrix) before onboarding external
      sellers. Verify packaged CLI and Desktop on supported systems, including
      restart during an open channel. Attach results to the reviewed release
      head. No skipped native test counts as evidence.

### Concurrency

- [x] Require [signed agreement](../tests/batch-window-negotiation.test.ts) on
      the channel profile before opening. Keep the sequential path. Pin the
      channel terms and bind each request to its own identity, reservation and
      verified usage. Reuse a deposit across requests. Only signed verified
      consumption is collectible. Check
      [approval and recovery](../tests/lab/managed-channel-local.ts) and
      [sequential compatibility](../tests/lab/channel-beta21.ts).
- [x] Run bursts of 1, 2, 8, 16 and 32 real requests where the seller permits.
      Measure higher limits separately with controlled workloads. Compare direct
      and network throughput, first token and completion latency. Cancel one
      request, stop an engine and restart each side. Verify other users continue
      and uncertain amounts stay recoverable.
      [Paired local bursts](managed-channel-lab.md#first-visible-text-and-model-changes)
      compare both engines on one channel per profile. Check
      [configured limits](../tests/lab/channel-capacity.ts) separately through
      500 controlled admissions, including refusal at the next slot. Combine
      [three streams and cancellation](../tests/lab/channel-local-blocks.ts),
      [two streams interrupted by a process exit](../tests/lab/channel-engine-restart.ts)
      and [both peers restarting](../tests/lab/channel-approval-recovery.ts).
      Require zero new deposits on reuse of an open channel. Withhold uncertain
      releases until verified. The
      [performance targets](channel-acceptance.md#concurrency-and-cancellation)
      and the release matrix remain separate.

### Transports

- [x] Exercise the production HTTPS and Iroh adapters in one process with
      [shared admission](../tests/lab/channel-transports.ts) and the
      [signed route resolver](../tests/transport-auto-recovery.test.ts). Across
      all four fixed recovery pairs, preserve the same approved prefix and
      verified receipt. In automatic mode block recovery until a signed
      announcement authorizes a reachable route.
- [x] Check the [hosted catalog](../tests/gateway-https-host.test.ts),
      [two shared spending keys](../tests/gateway-buyer-transport.test.ts) and
      [independent buyers](../tests/https-iroh-buyers.test.ts). One seller's
      capacity and fee schedule apply across listeners.
- [ ] Verify Iroh only, HTTPS only and dual sellers with a direct buyer and with
      the Gateway. Check the authenticated identity, quote, channel and receipt
      across interruption. A lost response after dispatch triggers
      reconciliation. Never repeat generation to downgrade or change transport.
      Require a
      [saved seller receipt under load](gateway-free-acceptance.md#gateway-clients-and-seller-routes)
      and repeat on the intended packaged clients.
- [x] Exercise the
      [nine local engine and route combinations](managed-channel-lab.md#local-engine-routes)
      on Qwen3-0.6B. Use one seller position, two keys, JSON and SSE with
      Ollama, llama.cpp and CPU vLLM. Check independent input metering, channel
      accounting and credits. Repeat with two accounts sharing a cold channel.
      Verify all callers enter within the negotiated capacity, the healthy Iroh
      route uses the window protocol and the HTTPS listener respects the same
      model limits. Check
      [listener shutdown](../tests/https-listener-lifecycle.test.ts) and
      [capacity derivation](../tests/seller-model-transport-capacity.test.ts).
      Validate external providers and target capacity separately.

### Managed buyers

- [x] Run the [bundled local Worker](../tests/lab/gateway-workerd.ts) and
      [four sandboxed coding clients](../tests/lab/gateway-coding-clients.ts).
      Verify key and billing scope, cached input, revocation and isolation of
      both accounts. The local identity issuer and upstream are fixtures. Check
      [buffered responses and capture](../tests/gateway-clients-fallback.test.ts)
      separately from
      [stream termination](../tests/gateway-responses-terminal.test.ts).
- [x] Exercise [all four coding clients](../tests/lab/gateway-agent-engine.ts)
      over a signed sequential Iroh channel, llama.cpp and LiteSVM. Match the
      Activity charge to the request and ledger entry. Require one generation
      and check key revocation on each client's route.
- [x] Reconcile
      [concurrent managed usage](../tests/lab/managed-channel-local.ts) with
      three approvals, one deposit, cancellation isolation, recovery and no
      remaining holds on a local validator with CPU vLLM.
- [x] Exercise the
      [two-account credit path](gateway-free-acceptance.md#independent-real-engine-check)
      over Iroh with a local issuer and CPU vLLM. Verify signed promotional
      amounts, true zero-price calls, per-key metrics and revocation.
- [x] Use the same network contracts as direct buyers. The
      [invited Worker](../tests/lab/gateway-managed-workerd.ts) uses a local
      OAuth issuer, two accounts, two keys and a single native buyer over Iroh.
      Check an empty balance, two simultaneous reservations, BYOK isolation, key
      revocation and replay after a delegated buyer restart. For each price,
      match four captures to individual approvals read back by request ID and
      four bilateral receipts from the local peers. Reconcile the buyer-signed
      cumulative amount on the local validator. The
      [packaged procedure](managed-channel-lab.md#packaged-readers-on-the-managed-channel)
      adds two sequential cases using journal copies before and after
      settlement. Verify [separate tariffs](../tests/gateway-managed.test.ts)
      with simulated approvals. Follow the
      [lab procedure](managed-channel-lab.md#invited-worker). Public
      registration keeps its separate funding policy. In the
      [two-seller exercise](managed-channel-lab.md#two-seller-preproduction-rehearsal),
      reuse one key across both local channels. Compare each engine with and
      without a discounted cache rate. Verify the signed amounts and Activity
      after restart. This evidence applies to preproduction. Retain the
      [priced installation check](network-compatibility-cache.md#rollout).
- [x] Compare
      [three approval profiles](managed-channel-lab.md#cpu-profile-comparison)
      on a single local CPU buyer. Reconcile each signed increment, settlement
      and refund. Record opening separately from time to first visible text.
- [x] Rehearse the [seller benchmark](../tests/lab/multiplychain-local.ts) with
      CPU vLLM, a local validator, synthetic balances and one spend cap across
      all seven requests. Check
      [negative cases](../tests/lab/multiplychain-recovery.test.ts). Reopen the
      payment journals and receipt queue, match both signed observations per
      request and reconcile settlement against the buyer balance. In each of the
      three local profiles require seven pairs, 574 approved units, 999,426
      returned and 1,999,426 remaining for the buyer at the fixture rates and
      token counts. Follow the
      [recovery checks](managed-channel-lab.md#recover-the-local-benchmark). A
      local rehearsal cannot establish live payment readiness.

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

### Released source rehearsal

Run the [nine buyer and seller combinations](../tests/lab/channel-beta21.ts) in
an isolated checkout with temporary buyer and lab homes, native Iroh loopback
and the local Git objects for both public releases. Each side uses one of the
two pinned sources or the candidate in the checkout.

| Tag              | Commit                                     |
| ---------------- | ------------------------------------------ |
| `v0.1.0-beta.21` | `18d19e05e4e56319cb775ca4d3bf9fa6c7f0031a` |
| `v0.1.0-beta.22` | `c5cd00ca09ced5c73b1ce54f357cb0ee588f6d39` |

```sh
node --import tsx --test tests/lab/channel-beta21.ts
```

- A local discovery index carries a signed catalog with a future profile and a
  future-only sibling. Check selection, cache price, signature and digest
  binding. Only two candidate peers may negotiate a signed window. Both public
  releases must reject a quote with that window.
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

### Packaged CLI readers

Use verified macOS arm64 artifacts outside any working profile and the native
Node version required for the checkout. The
[reader test](../tests/lab/channel-cli-reader.ts) expects absolute paths inside
the temporary directory. It denies network access to each CLI and uses a
separate copy of each journal for each reader.

```sh
GYBLOS_LAB_BETA21_CLI="$BETA21" GYBLOS_LAB_CANDIDATE_CLI="$CANDIDATE" \
  node --import tsx --test --test-concurrency=1 tests/lab/channel-cli-reader.ts
```

The reference is the public `gyblos@0.1.0-beta.21` npm CLI. Verify package
integrity, platform and version. In a temporary installation include the
matching `@gyblos/seller-darwin-arm64` package and its exact Iroh dependency and
platform binding. Check that the reference reports its version inside the
isolated test environment. First set the candidate path to the verified public
`gyblos@0.1.0-beta.22` CLI with its own matching packages. Then repeat with a
local candidate built from the worktree with `tooling/native-build-cli.ts`, the
host Node binary and an isolated output directory. Leaving out the second path
tests the source candidate only. Require matching `buyer channels --json`
results from both executables on both writers. Each writer creates one active
sequential channel and one separate case with a pending request. Require 80
approved on a 10,000 deposit, a refund estimate of 9,920 only for the settled
requests, and no estimate while a third request remains unresolved. Compare
names and hashes before and after every read. This covers read compatibility.
Distribution still requires the actual binaries to own, reopen, use and settle
their channel after restart on each supported platform.

### Packaged Desktop buyers

Verify the macOS arm64 checksums against the published beta 21 and beta 22
releases. Keep the signed beta 21 app as the reference. Set the candidate path
to the published beta 22 app, then repeat with the separate local build using an
ad hoc signature. Both candidates carry the beta 22 manifest version. Record
their provenance separately. Put each extracted `Gyblos.app` in its own private
directory under the canonical system temporary directory. Set the variables
below to absolute paths. Install the project's pinned Electron. The
[utility process test](../tests/lab/channel-desktop-reader.ts) checks both app
signatures and exact manifest versions before executing the buyer service from
each packaged archive. The test driver uses a separate Electron host with
network access denied and writes restricted to its disposable directory.

```sh
GYBLOS_LAB_BETA21_DESKTOP="$PREVIOUS_APP" \
GYBLOS_LAB_CANDIDATE_DESKTOP="$CANDIDATE_APP" \
  node --import tsx --test --test-concurrency=1 tests/lab/channel-desktop-reader.ts
```

Use both writers and three states for six comparisons. A restarted buyer must
read the three-channel limit saved by the previous process. A lower deposit is
accepted for an empty pool. With an open or uncertain channel both versions must
refuse it, preserve the original deposit and leave every pool file unchanged.
Together with the four CLI comparisons this covers ten offline transitions. For
a settled channel, follow the
[managed channel test](managed-channel-lab.md#packaged-readers-on-the-managed-channel).
Record the first observation of closure, recheck the exact used and returned
amounts with the CLI pair, and require both Desktop versions to accept a smaller
deposit without changing that recorded history. Launching the complete signed
apps, exercising an active stream through restart and reconciling on the
supported platforms remain release checks.
