# Gateway software acceptance

Each row names the corresponding item in the
[release checklist](gateway-free-acceptance.md). A check here means its local
assertions passed. Reopen it if the relevant test fails, skips a required case
or lacks the intended dependency. Update the row, linked tests and the release
checklist together when behavior changes. Revalidate on the combined candidate
after integrating another branch.

The last three rows retain their deployment names so the two lists can be
compared directly. Their local tests use a synthetic GitHub issuer and temporary
credentials. Deployed reader versions, live account consent and approval to open
traffic need independent evidence. Commercial invoice reconciliation is an
[optional internal audit](gateway-free-acceptance.md#optional-internal-invoice-reconciliation).
The [channel roadmap](channel-acceptance.md) separately tracks latency,
sustained load and recovery targets.

## Integration and recovery

- [x] **B22-1** Upgrade a populated D1, retain permissions, balances, holds and
      unknown historical measurements. Exercise the bundled Worker and shared
      socket. [`gateway-d1-upgrades`](../tests/gateway-d1-upgrades.test.ts),
      [`gateway-workerd`](../tests/lab/gateway-workerd.ts),
      [`gateway-managed-workerd`](../tests/lab/gateway-managed-workerd.ts).
- [x] **B22-2** Reconcile 100 accounts, 1,000 operations, 20 cancellations and
      one settled channel. Compare unique request IDs, ledger entries, daily
      aggregates and captures. [`gateway-scale`](../tests/lab/gateway-scale.ts),
      [`gateway-managed`](../tests/gateway-managed.test.ts).
- [x] **B22-3** Alternate direct and routed measurements, recover from
      disconnects and engine exit, and reuse the first channel after a model
      change. Performance targets remain separate.
      [`gateway-route-benchmark`](../tests/lab/gateway-route-benchmark.ts),
      [`https-channel-switch`](../tests/https-channel-switch.test.ts),
      [`transport-auto-recovery`](../tests/transport-auto-recovery.test.ts),
      [`channel-crash`](../tests/lab/channel-crash.ts),
      [`channel-pressure`](../tests/lab/channel-pressure.ts),
      [`channel-execution-failures`](../tests/lab/channel-execution-failures.ts),
      [`channel-engine-restart`](../tests/lab/channel-engine-restart.ts),
      [`model-switch-local`](../tests/lab/model-switch-local.ts).

## Account access and the shared pool

- [x] **OPEN01** Refuse unsafe combinations of signup, buyer roles and model
      policy. Require a usable issuer for a campaign-only installation.
      [`gateway-init`](../tests/gateway-init.test.ts),
      [`gateway-promotion-access`](../tests/gateway-promotion-access.test.ts).
- [x] **OPEN02** Exercise callback binding, invitations, open signup and
      separate account identities. Use a local OAuth issuer.
      [`gateway-open`](../tests/gateway-open.test.ts),
      [`gateway-web-auth`](../tests/gateway-web-auth.test.ts).
- [x] **OPEN03** Scope keys, limits and history to their account. Confirm
      revocation takes effect on subsequent authenticated calls. Check both IDs
      against the active policy and preserve version one buyer keys.
      [Policy isolation](../tests/gateway-mask-isolation.test.ts),
      [buyer key compatibility](../tests/buyer-api-key-hint.test.ts),
      [`gateway-open`](../tests/gateway-open.test.ts),
      [`gateway-public-browser`](../tests/lab/gateway-public-browser.ts).
- [x] **OPEN04** Accept configured sellers and models only. Keep catalogs
      isolated across buyer connections and generations. Recheck an unanswered
      identity lookup on the next question. Preserve an explicit denial. Refresh
      a superseded listing for the busy seller on the next poll. Reject a replay
      without extending the wait.
      [Queued discovery](../tests/buyer-queued-discovery.test.ts),
      [`buyer-identity-unanswered`](../tests/buyer-identity-unanswered.test.ts),
      [`gateway-shared-host`](../tests/gateway-shared-host.test.ts),
      [`gateway-catalog-read`](../tests/gateway-catalog-read.test.ts).
- [x] **OPEN05** Cancel a stream without blocking the other caller. At capacity
      return a temporary refusal, then reuse the released slot.
      [`gateway-ollama-pool`](../tests/lab/gateway-ollama-pool.ts),
      [`gateway-free-pool`](../tests/gateway-free-pool.test.ts).
- [x] **OPEN06** Follow the English and Spanish guides. Open Playground from
      Overview on first sign-in, require visible text and final usage without an
      error and check the Activity ID before creating any key. Then exercise key
      management and Activity. Check consent withdrawal and browser privacy
      controls.
      [`docs-gateway-channels`](../tests/docs-gateway-channels.test.ts),
      [`gateway-shared-ui`](../tests/gateway-shared-ui.test.ts),
      [`gateway-privacy`](../tests/lab/gateway-privacy.test.ts),
      [`gateway-public-browser`](../tests/lab/gateway-public-browser.ts).
- [x] **OPEN07** Match measured engine tokens to keyed Activity. Refresh signed
      listings on the next lookup after expiry.
      [`gateway-native-listing`](../tests/gateway-native-listing.test.ts),
      [`gateway-ollama-pool`](../tests/lab/gateway-ollama-pool.ts).

## Client and seller compatibility

- [x] **CLIENT01** Accept supported client fields, reject unsupported requests
      before dispatch and preserve endpoint-specific errors.
      [`gateway-clients`](../tests/gateway-clients.test.ts),
      [`gateway-workerd`](../tests/lab/gateway-workerd.ts).
- [x] **CLIENT02** Run Codex, Claude Code, OpenCode and Pi against loopback
      only, first with controlled responses and then with local inference.
      [`gateway-coding-clients`](../tests/lab/gateway-coding-clients.ts),
      [`gateway-agent-engine`](../tests/lab/gateway-agent-engine.ts).
- [x] **CLIENT03** Verify discovery, transport selection and seller binding
      before sending an HTTPS request.
      [`gateway-https-host`](../tests/gateway-https-host.test.ts),
      [`discovery-index-transports`](../tests/discovery-index-transports.test.ts).
- [x] **CLIENT04** Exercise the two managed clients across Iroh, HTTPS and both
      transport settings. Preserve the signed session and account isolation.
      [`gateway-buyer-transport`](../tests/gateway-buyer-transport.test.ts),
      [`gateway-engine-transports`](../tests/lab/gateway-engine-transports.ts).
- [x] **CLIENT05** Keep inference and cancellation responsive during delayed
      receipt delivery. Bound receipt work and preserve the healthy listener.
      [`gateway-free-transport`](../tests/gateway-free-transport.test.ts),
      [`free-receipt-seller`](../tests/free-receipt-seller.test.ts),
      [`https-listener-lifecycle`](../tests/https-listener-lifecycle.test.ts).

## Offers and promotional credit

- [x] **MODEL01** Enforce each model's slots and the shared seller limit. Return
      capacity after release.
      [`seller-offer-capacity`](../tests/seller-offer-capacity.test.ts),
      [`seller-offers-several`](../tests/seller-offers-several.test.ts).
- [x] **MODEL02** Validate sponsorship before reserving daily credit. Consume
      measured usage once and release the unused ceiling.
      [`free-credits-bounded`](../tests/free-credits-bounded.test.ts),
      [`free-credits-promotion`](../tests/free-credits-promotion.test.ts).
- [x] **MODEL03** Sign the selected model policy and preserve the published
      fields read by earlier clients.
      [`seller-offer-catalog`](../tests/seller-offer-catalog.test.ts),
      [`seller-policy-vector`](../tests/seller-policy-vector.test.ts).
- [x] **MODEL04** Keep claims separate across accounts and consistent across
      keys for one account. Tie each charge to one grant. Verify one atomic
      reservation and debit even if the caller loses the reply or retries.
      [`free-credits-usage-atomicity`](../tests/free-credits-usage-atomicity.test.ts),
      [`free-credits-usage-races`](../tests/free-credits-usage-races.test.ts),
      [`gateway-promotion-isolation`](../tests/gateway-promotion-isolation.test.ts),
      [`gateway-credits-local`](../tests/lab/gateway-credits-local.ts).
- [x] **MODEL05** Honor the seller's opt-in and the key scope. Display the
      actual funding mode and reject reused dispatch IDs.
      [`gateway-promotions`](../tests/gateway-promotions.test.ts),
      [`gateway-promotions-ui`](../tests/gateway-promotions-ui.test.ts).
- [x] **MODEL06** Run two local engines together with different offer limits.
      Replay the eligible request without a second generation or charge.
      [`seller-offers-local`](../tests/lab/seller-offers-local.ts).
- [x] **MODEL07** Approve two synthetic bills, settle one channel on the local
      validator and check the refund and both payees.
      [`seller-offers-local`](../tests/lab/seller-offers-local.ts).

## Cache measurement and pricing

- [x] **CACHE01** Distinguish an absent cache rate, an explicit zero and the
      full price. Round the combined charge once.
      [`seller-cache-price`](../tests/seller-cache-price.test.ts),
      [`cached-pricing`](../tests/cached-pricing.test.ts).
- [x] **CACHE02** Keep the catalog compatible and bind the approved rate to the
      signed quote, buyer ceiling and renewal.
      [`cached-price-quote`](../tests/cached-price-quote.test.ts),
      [`buyer-cache-renewal`](../tests/buyer-cache-renewal.test.ts).
- [x] **CACHE03** Validate signed counts and the terminal charge. Discard
      inconsistent measurements without creating a discount.
      [`batch-cache-price`](../tests/batch-cache-price.test.ts),
      [`session-blocks-cache`](../tests/session-blocks-cache.test.ts).
- [x] **CACHE04** Match the signed credit report to the reservation. Cover old
      and new reports and replay.
      [`free-credits-cache`](../tests/free-credits-cache.test.ts).
- [x] **CACHE05** Require the reviewed rate before a managed hold. Preserve
      usage and cost through provider-specific formats.
      [`gateway-cache-pricing`](../tests/gateway-cache-pricing.test.ts),
      [`gateway-merchant-cache`](../tests/gateway-merchant-cache.test.ts).
- [x] **CACHE06** Verify cache hits, approved balance and final refund with
      Qwen, three local engines and the Solana validator.
      [`cache-policy-local`](../tests/lab/cache-policy-local.ts).
- [x] **CACHE06b** Report measured reads at the regular price even without a
      discount. Keep zero distinct from an unknown observation.
      [`cached-input`](../tests/cached-input.test.ts),
      [`cache-policy-local`](../tests/lab/cache-policy-local.ts).
- [x] **CACHE06c** Keep cache evidence in buyer records, free and paid receipts
      without extending a legacy contract silently.
      [`free-receipt-policy`](../tests/free-receipt-policy.test.ts),
      [`paid-cache-receipts`](../tests/paid-cache-receipts.test.ts).
- [x] **CACHE06d** Refresh the selected Activity row, distinguish unknown, zero
      and positive reads, and count coverage only for measured calls.
      [`gateway-cache-activity`](../tests/gateway-cache-activity.test.ts),
      [`gateway-cache-view`](../tests/lab/gateway-cache-view.ts).
- [x] **CACHE07** Check historical migrations and packaged readers offline.
      Reopen a local deposit across mixed source builds and rollback with
      legacy, measured and discounted invoices. Check the signed usage against
      measured cache reads and the final refund. For each tariff match four
      bilateral receipts to the delegated execution bindings, Activity, D1
      captures and the reopened approval ledger. Check each cumulative amount
      against the signed receipt and the deposit against the channel terms.
      Reject a one-unit change in either value. Require a positive read after
      restart, correct pricing when reporting is disabled again and continuous
      channel coverage even with interleaved ranges. Repeat with packaged
      readers on copies of the sequential pool before settlement and after the
      first observed closure. Verify the refund, stable closure time and
      permission to lower the deposit only once the channel has closed. Use a
      single browser key across two sellers. Exchange their tariffs and compare
      every signed amount, reservation, capture, Activity detail and refund
      after reopening the buyer and seller journals. Require HTTP 401 after
      revocation, including the early exit path.
      [Operator rehearsal](../tests/lab/managed-channel-rehearsal.ts),
      [browser cleanup](../tests/lab/gateway-public-browser.ts),
      [`gateway-managed-workerd`](../tests/lab/gateway-managed-workerd.ts),
      [`cache-policy-local`](../tests/lab/cache-policy-local.ts),
      [`gateway-cache-rollout`](../tests/lab/gateway-cache-rollout.ts),
      [`channel-cli-reader`](../tests/lab/channel-cli-reader.ts),
      [`channel-desktop-reader`](../tests/lab/channel-desktop-reader.ts),
      [`buyer-channel-usage`](../tests/buyer-channel-usage.test.ts),
      [`d1-preflight`](../tooling/d1-preflight.test.ts).

## Hosted models and seller estimates

- [x] **HOST01** Keep hosted cache controls opt-in and provider-specific. Derive
      separate cache scopes for different peers.
      [`engine-prompt-cache`](../tests/engine-prompt-cache.test.ts),
      [`offer-profit`](../tests/offer-profit.test.ts).
- [x] **HOST02** Reject incomplete terminal usage on strict streams. Count cache
      writes and extra output exactly once for private costs.
      [`engine-prompt-cache`](../tests/engine-prompt-cache.test.ts),
      [`engine-cut-tool-call`](../tests/engine-cut-tool-call.test.ts).
- [x] **HOST03** Validate per-model cost and margin rules. Keep upstream costs
      out of public quotes.
      [`seller-offer-cost`](../tests/seller-offer-cost.test.ts),
      [`node-config-schema`](../tests/node-config-schema.test.ts).
- [x] **HOST04** Reject a promotion that would cut a model rate below the
      seller's configured minimum.
      [`control-quotes-promo`](../tests/control-quotes-promo.test.ts),
      [`offer-profit`](../tests/offer-profit.test.ts).
- [x] **HOST05** Calculate the increase in the seller share at each checkpoint.
      Keep another request's intervals separate.
      [`offer-profit`](../tests/offer-profit.test.ts),
      [`offer-earnings`](../tests/offer-earnings.test.ts).
- [x] **HOST06** Keep seven UTC days of private per-model estimates and report
      missing measurements and losses.
      [`offer-earnings`](../tests/offer-earnings.test.ts),
      [`offer-earnings-status`](../tests/offer-earnings-status.test.ts).
- [x] **HOST07** Verify private [seller costs](configuration.md#cost) per model.
      With the same offer and usage, changing only the cache costs changes the
      estimate while preserving the buyer price when no margin target is set.
      Reconcile ten controlled Mistral-compatible and Anthropic generations
      against estimated costs, signed approvals, the refund and local token
      balances. [`seller-offer-cost`](../tests/seller-offer-cost.test.ts),
      [`offer-profit`](../tests/offer-profit.test.ts),
      [`gateway-hosted-reconciliation`](../tests/lab/gateway-hosted-reconciliation.ts).

## Local counterparts of installation checks

- [x] **Live supply** Exercise signed local listings, model eligibility,
      capacity limits and recovery with two native buyers. Check promotional
      eligibility separately.
      [`gateway-ollama-pool`](../tests/lab/gateway-ollama-pool.ts),
      [`gateway-credits-local`](../tests/lab/gateway-credits-local.ts).
- [x] **Live customer journey** Use two fresh browser profiles, the built UI, a
      synthetic GitHub issuer and an actual local engine. Verify seven separate
      requests on two shared Iroh buyers, one cancellation, per-key totals and
      both revocations. Match every Activity ID exactly once per workspace.
      Verify profile removal after each visit, including interrupted setup.
      Check bounded retries for a busy directory.
      [`remove-tree`](../tests/remove-tree.test.ts),
      [`gateway-public-browser`](../tests/lab/gateway-public-browser.ts).
- [x] **Live campaign** Require confirmation in a mixed pool and in a
      campaign-only pool. Verify separate grants, signed reports and final
      balances with local vLLM. Check that a free request after a claim leaves
      both balances unchanged.
      [`gateway-credits-local`](../tests/lab/gateway-credits-local.ts).

## Verification procedure

Start with the
[clean checkout procedure](gateway-free-acceptance.md#repeat-locally) and run
`node --import tsx --test tooling/gateway-acceptance.test.ts`. The check
compares case identifiers in order, recounts release checks and verifies the
executable evidence links for checked software rows and both HOST07 rows. It
does not execute those tests or approve a release. Run the linked product and
tooling tests with the project test runner. Use the linked sections of the
release checklist for each native suite. Keep test homes empty, isolate browsers
and use only disposable test tokens and local servers. Build the Gateway before
a workerd or UI check.

1. Follow the [native lab](managed-channel-lab.md) for the managed channel, real
   engine profiles, paired timings, errors and settlement. Follow the
   [seller lab](../tests/lab/seller-offers-local.md) for a validator, two priced
   responses and a refund. Use a fresh ledger per exercise.
2. With the same local validator prerequisites and pinned token program, run the
   cache rollback and hosted accounting tests below. The rollback test requires
   both [pinned source revisions](network-compatibility.md) in local Git
   history. It uses installed SDKs. Repeat the separate offline checks for
   [packaged CLI and Desktop](network-compatibility.md) using verified official
   packages and the local build.
3. Follow the
   [local buyer and campaign setup](gateway-free-acceptance.md#independent-real-engine-check)
   before testing promotional models. Include both public pool configurations
   and the invited profile. Follow the
   [two-buyer setup](managed-channel-lab.md#test-two-private-free-buyers) to
   isolate the Ollama model store and reserve port 18570. Use Qwen3-0.6B and set
   `CHROME_BIN` to a Chromium-compatible executable such as Brave. The fixture
   intercepts page traffic before navigation and dispatches it to the local
   Worker. The browser test never needs GitHub credentials, provider keys or a
   production URL.
4. Compare each request ID, its owner, terminal status, token counts, funding
   and hold state. For the local validator compare the signed cumulative balance
   to the seller and treasury changes, the rounding remainder and the buyer
   refund. Preserve only aggregate evidence. Run type checks, the affected
   builds and the documentation checks.

```sh
node --import tsx --test --test-concurrency=1 \
  tests/lab/gateway-cache-rollout.ts tests/lab/gateway-hosted-reconciliation.ts
CHROME_BIN="${CHROME_BIN:?Set the Chromium executable}" node --import tsx --test --test-concurrency=1 \
  tests/lab/gateway-public-browser.ts tests/lab/gateway-privacy.test.ts \
  tests/lab/gateway-cache-view.ts
```

When preparing to launch, complete the
[installation checks](gateway-free-acceptance.md#checks-before-promotion)
independently. A code change never grants deployment or payment permission.
