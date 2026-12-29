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

## Rollout

- [ ] Apply the
      [credit migration and dual reader](free-credits.md#upgrade-an-existing-credit-service-for-cache-reads)
      before upgrading designated sellers. Keep support for pending old and new
      reports until the service reconciles all reservations. Never retry a
      credit failure against a wallet.
- [ ] Upgrade receipt consumers before sending extended receipts. Exercise mixed
      packaged peers and rollback with both price shapes. Keep this release
      check open until deployment is authorized and verified.
