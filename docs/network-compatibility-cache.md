# Phase 2 usage and prices

Keep these checks current when changing the control exchange, metering, receipts
or the credit service. A checked row covers the listed evidence. Binary
interoperability and public deployment require separate verification.

## Compatibility checklist

- [x] Preserve unknown, measured zero and positive reads in
      [engine adapters](../tests/cached-input.test.ts). Propagate them through
      [free execution](../tests/inference-pipeline.test.ts),
      [paid terminals](../tests/batch-cache-price.test.ts),
      [streamed checkpoints](../tests/session-blocks-cache.test.ts),
      [stopped answers](../tests/stopped-answer-cache.test.ts),
      [answers cut at a second call](../tests/one-tool-call-cache.test.ts) and
      [promotional reports](../tests/free-credits-cache.test.ts). Check the
      subset against total input. A buyer cannot independently establish
      physical reuse.
- [x] Leave the original public listing and unnegotiated result unchanged.
      Exercise [current](../tests/cached-price-quote.test.ts) and
      [earlier peers](../tests/cached-price-routing.test.ts), the
      [signed quote with its ceiling](../tests/control-cache-vectors.test.ts),
      [free receipt](../tests/free-receipt-policy.test.ts),
      [channel receipt](../tests/paid-cache-receipts.test.ts) and
      [separate credit domains](../packages/protocol/vectors/free-credit-cache.json).
      A welcome question has a private signed report instead of a public sale. A
      receipt binds usage when receipt exchange is enabled. The transport does
      not add an independent signature to every text fragment.
- [x] Cover [integer pricing and maximums](../tests/cached-pricing.test.ts),
      [per-model rates](../tests/seller-cache-price.test.ts),
      [Auto limits](../tests/buyer-auto-cli.test.ts),
      [funded renewals](../tests/buyer-cache-renewal.test.ts) and
      [promo refusal](../tests/control-quotes-promo.test.ts). A refused coupon
      is sent again only in the retry without a hard read ceiling, which lowers
      the input ceiling to it. Price the worst case for reservation, round the
      combined cost once and keep seller costs outside the buyer charge.

## Reproduce the local proof

Use a temporary home and the pinned Node version. Run the linked tests with
`node --import tsx --test`. The
[wire specification](../packages/protocol/SPEC.md) and
[billing example](payment-sessions.md#cache-reads) define the expected values.
Test startup clock drift with
[the synthetic offer](../tests/lab/batch-offer-quote.test.ts).

For the [engine and validator case](../tests/lab/cache-policy-local.ts), put
`solana-test-validator` and the engine binary on PATH. Point `GYBLOS_LAB_TOKEN`
to the SPL Token program matching the SHA-256 in
[the fixture](../tests/lab/offer-validator-local.ts). Start with an empty
temporary home and temporary directory, including isolated `GYBLOS_HOME` and
`GYBLOS_LAB_HOME`. Run
`node --import tsx --test --test-concurrency=1 tests/lab/cache-policy-local.ts`
once per engine, sequentially. For llama.cpp set `GYBLOS_LAB_GGUF` to the local
model file. For Ollama set `GYBLOS_LAB_OLLAMA=1` and point `OLLAMA_MODELS` at a
local store containing `qwen2.5:0.5b`. The fixture starts and stops loopback
children and uses ephemeral signers and a private ledger.

In this worked example both engines and the buyer agree on 287 reads in 288
input tokens for each case. The table lists synthetic atomic units for a
1,000,000-unit deposit with one channel per engine. Output lengths vary, so
recompute each charge from the observed usage on every run.

| Engine    | Omitted | Equal | Discounted | Zero read rate | Free model | Settled | Refunded |
| --------- | ------: | ----: | ---------: | -------------: | ---------: | ------: | -------: |
| llama.cpp |     317 |   306 |         89 |              8 |          0 |     720 |  999,280 |
| Ollama    |     306 |   306 |         93 |             18 |          0 |     723 |  999,277 |

The validator case exercises the declared, sequential whole-answer channel over
loopback with a synthetic signed offer. Control negotiation, interrupted blocks,
credit replay and signed receipt vectors have separate tests. This does not
certify real funds, third-party providers, a packaged binary or concurrent calls
on one payment channel.

## Exercise an upgrade and rollback locally

Keep the validator prerequisites above and a local checkout with the pinned beta
21 and beta 22 revisions. Run
`node --import tsx --test tests/lab/gateway-cache-rollout.ts` with an isolated
test home. The [restart matrix](../tests/lab/gateway-cache-rollout.ts) loads the
two release sources and the candidate with the installed SDKs. Each side
observes settlement through its own version and journal.

Open once on beta 21, run all nine pairings and return to beta 21 on both sides.
Reopen the journals between pairings. Three synthetic generations per stage
cover the original two-rate quote without cache reporting, a measured read at
full price and a measured read at the agreed lower price. Require charges of 40,
40 and 34 respectively. Check all 30 signed approvals, a single channel
identifier, zero reserved at each boundary, 1,140 charged and 998,860 refunded
from the original 1,000,000. Each release must read both journals before the
next step. Repeat the separate
[packaged reader checks](network-compatibility.md) offline. Those binaries read
isolated copies. The source builds perform the debits in the lab. Follow the
[managed channel procedure](managed-channel-lab.md#packaged-readers-on-the-managed-channel)
to compare those readers with a pool that contains signed vLLM usage before
settlement and after the first closed-channel observation.

## Rollout

- [x] Apply the
      [credit migration and dual reader](free-credits.md#upgrade-an-existing-credit-service-for-cache-reads)
      before upgrading designated sellers. Keep support for pending old and new
      reports until the service reconciles all reservations. Never retry a
      credit failure against a wallet. The hosted service had the cache column
      before the reader upgrade and zero outstanding reservations on both sides
      of the update. The
      [v2 restart](../tests/free-credit-compatibility.test.ts) and
      [negotiated report](../tests/free-credits-cache.test.ts) tests use
      synthetic grants. Both reject a second report with 409 and refund only
      once. Live claims remain a separate
      [installation check](gateway-free-acceptance.md#checks-before-promotion).
- [ ] **Priced installation.** Upgrade receipt consumers before sending extended
      receipts. Exercise mixed packaged peers and rollback with both price
      shapes. The collector advertises v3. The published CLI and Desktop buyer
      utilities and the candidate completed the pinned free route, including a
      return to beta 21. The
      [operator's Activity check](gateway-free-acceptance.md#cache-read-pricing)
      covers the separate hosted requests. Keep this release check open for
      signed charges on the intended priced installation. Never infer that a
      zero-price receipt approved a channel payment.

The
[two-seller rehearsal](managed-channel-lab.md#two-seller-preproduction-rehearsal)
can complete CACHE07 for preproduction only. The local issuer, synthetic
deposits and read-only packaged checks cannot clear the priced installation
above. Preserve the request binding during a reservation and obtain separate
authorization before a production trial. Do not change production funding
settings to finish the local checklist.

For the [installation check](gateway-free-acceptance.md), keep the shared buyers
running. Sign in normally on a dedicated operator profile with no wallet funds,
a zero request cap, a pinned designated free seller and failover disabled.
Verify the current catalog, seller identity, model and price before each
request. Run the published CLI and Desktop, then the candidate and a return to
the previous release. Use the same profile sequentially. Match the response
usage to its countersigned free receipt. Require zero amount and fee and an
unchanged empty channel list. A missing counter stays unknown.

1. Before signing in, require an empty channel list, both price ceilings at
   zero, `max_usdc = "0"`, `failover = "never"` and no automatic paid route. Use
   a fresh home, the verified seller identity and the same model and
   quantization throughout. Stop if the catalog or either price changes.
2. For the CLI, start `gyblos buyer free --seller <node-id> --no-auto-channel`.
   Send a small, fixed synthetic input to its authenticated loopback
   `/v1/chat/completions`. Stop and await the endpoint before switching clients.
3. For the packaged Desktop buyer service, use the owner's authenticated
   `/v1/gyblos/status` and the returned model, output limit and policy ID.
   Reproduce the desktop host's explicit Free selection on
   `/v1/gyblos/channel-chat` with the quoted policy ID in `If-Match`, the header
   `gyblos-explicit-free: free` and `gyblos_free_only` set to true in the body.
   The public OpenAI route rejects that Desktop field. This checks the utility
   process, so report visual testing separately.
4. Require exactly one new, distinct, completed receipt for each success. Verify
   both signatures, the buyer's agreement, the pinned owner and node, the
   selection and the input, output and cached counts. Record refusals separately
   and recheck the catalog before another free attempt. Stop on uncertain
   payment or any new channel. Sign out only this temporary buyer device, then
   confirm the clients report a signed-out state.

In the operator's Gateway workspace, issue a short-lived test key without
provider or purchased-credit permissions. Select only the designated offer
listed as free. Match each returned request ID to a single Activity row and the
correct key. Run JSON once, then request usage in a stream and require the
terminal marker. Compare the detail panels and per-key totals to the returned
counts. Require no managed operation, external operation or balance movement for
either ID. Revoke that key even on failure and confirm HTTP 401. Keep direct and
Gateway request IDs separate. Discovery, an expired sign-in and offline journal
reads cannot prove a live inference. Use only synthetic funds on a local
validator for the nonzero rate checks. Never publish private identities,
credentials, receipts or journal files.

For the priced installation check, use the
[private evidence contract](analytics-data-health.md#evidence-contract). The
[native delegated route](../packages/buyer/src/managed-chat.ts) requires a
positive limit, a pinned seller and mainnet USDC. A free key cannot exercise
that route. Keep it disabled for the operator exercise above.

Before a separately authorized rehearsal, confirm that the installation can
retain the association from the Gateway request to the buyer's execution ID,
digest and seller while the reservation exists. Without that private link, stop
before submitting a priced request. Compare the signed usage and rate card with
the matched Activity entry, approval, capture and final refund. Repeat with
ordinary pricing and a negotiated cache price, including restart and rollback.
An approval total alone cannot attribute a charge to a key. Keep the check open
if the installation cannot provide that evidence.
