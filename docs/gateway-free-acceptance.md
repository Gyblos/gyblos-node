# Open registration, free models and welcome credit

**40/42 release checks complete.** The two remaining
[installation checks](#checks-before-promotion) cover the live customer journey
and campaign. HOST07 verifies the seller's configured costs in a local lab.

Use this checklist with the [operator guide](gateway.md#open-registration) and
[ADR 0113](adr/0113-open-gateway-free-buyers.md) and
[ADR 0102](adr/0102-model-capacity-and-sponsored-credit.md). Update the affected
check, linked assertions and outstanding evidence together whenever access,
admission, model eligibility, pricing, key handling, metrics or the console
changes. Reopen a check if its proof fails or is skipped. Keep live verification
separate from local acceptance. Public signup does not exercise a paid channel.

Track the [software checks](gateway-code-acceptance.md) separately for the same
cases. Update both lists and run the
[index test](../tooling/gateway-acceptance.test.ts) with the affected proofs.
The installation decisions below require their own evidence.

**Production billing remains blocked.** CACHE07 records the isolated
preproduction decision. Its
[priced production check](network-compatibility-cache.md#rollout) remains
independently required before enabling any priced seller. A completed
preproduction check alone cannot authorize a launch, a paid request or Stripe.

## Gateway integration

The following workstreams describe local readiness. Live checks require separate
evidence from the intended installation.

| Area                           | Acceptance evidence                                                                                                          | Limits                                                                                                       |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| GW1 · Database upgrades        | [Populated D1 fixtures](../tests/gateway-d1-upgrades.test.ts) and [history checks](../tooling/d1-preflight.test.ts)          | Verify each deployed history against the [upgrade guide](gateway.md#d1-upgrade-checks) before any migration. |
| GW2 · GitHub and shared buyers | OPEN01–OPEN07 cover identity, keys, quotas, cancellation, discovery, native use and Activity.                                | The local OAuth issuer and inference backend are fixtures. The Worker and WebSocket run locally.             |
| GW3 · Offers and credits       | MODEL01–MODEL07 and CACHE01–CACHE06d separate free traffic, promotional balances and managed charges.                        | Campaign enrollment requires a live check. HOST07 uses private rates supplied by the seller.                 |
| GW4 · Concurrent paid channels | [G01–G04](channel-acceptance.md#managed-gateway) cover independent budgets, partial delivery, approval recovery and metrics. | Local Solana, a CPU model and synthetic funds. Keep billing and Stripe off.                                  |

## Beta 22 local integration

These three checks cover the combined Gateway, Network and Analytics build.
Repeat them after a change to the relevant paths. Reopen a check if any linked
assertion fails. The [channel roadmap](channel-acceptance.md) tracks separate
load and crash targets.

- [x] **B22-1 · Integration.** Start from a fresh checkout, verify the
      [socket dependency](../tooling/gateway-dependencies.test.ts) and exercise
      the installed bridge. Upgrade both empty and populated databases with
      [preserved histories](../tests/gateway-d1-upgrades.test.ts). Apply
      `0009_gateway_analytics.sql` after `0008_gateway_byok_operation.sql` and
      `0004_credit_analytics.sql` after the credit cache migration. Preserve
      balances, outstanding reservations, permissions and historical unknowns.
      Include the Analytics history through `0008_prepared_reports.sql`. Verify
      the [Worker bundle](../tests/lab/gateway-workerd.ts) and
      [opt-in changes](../tests/analytics-consent-cutoff.test.ts). Connect two
      accounts to one socket. Confirm that
      [masking history](../tests/gateway-mask-isolation.test.ts) stays separate
      for each key and Playground, the opaque tag never appears in Activity and
      an older connector still receives its original frame. A refused tool call
      keeps its masked command only for the same scope, call ID and conversation
      through the last user message or tool result. Ignore system messages and
      assistant text added after that boundary. A different account, key,
      history, missing tag or eviction keeps the notice. Check the
      [upgrade order](gateway.md#shared-buyer-masking). Follow the
      [split receipt rollout](receipts.md#rolling-out-split-receipts) before any
      writer upgrade. In the separate
      [invited Worker](../tests/lab/gateway-managed-workerd.ts), require two
      OAuth sign-ins from the local issuer and two API keys issued by the
      console. Disable public signup and checkout. Require a hold per key, one
      native channel and four approvals across revocation and two delegated
      endpoint restarts. Give the accounts different input lengths and require
      different approved amounts. Consume each response on arrival even if the
      other account is still generating. Read each approval from the reopened
      buyer and match the tokens and amounts to the right key. A repeated
      operation must keep its reference without new inference. The BYOK
      connection is private to its owner.
- [x] **B22-2 · Counting and settlement.** Run the
      [shared workload](managed-channel-lab.md#shared-workload-and-signed-settlement)
      with llama.cpp and the local validator. Require 100 separate accounts and
      keys, 1,000 unique operations, one buyer, one seller, one channel, 980
      full deliveries, 20 cancellations and no duplicate charges. With
      [two simulated tariffs](../tests/gateway-managed.test.ts), the same usage
      must capture 200 and 400 micro-USD, with neither hold remaining. Recover
      20 complete approvals without another generation. Reconcile all 1,000
      usage rows with the ledger. With 31 input and eight output tokens per
      request require 8,000 micro-USD captured, 7,000 seller-channel units
      approved, 993,000 test units returned and no pending balance. Match the
      [validator balances](managed-channel-lab.md#shared-workload-and-signed-settlement)
      to 6,731 seller units, 268 treasury units and one unit of rounding. The
      100 outstanding requests in each wave share eight llama.cpp slots. Include
      the 20 verified charges on cancelled deliveries in spending. Exclude these
      deliveries from the 980 successes. The
      [controlled replay](../tests/lab/gateway-scale.ts) partitions those
      successes into 400 and 580 on consecutive UTC days. Deduplicate 64
      repeated events and compare source and destination fingerprints per day.
      Compare known zero and unknown cache observations in separate fixtures.
      Check [paid conversion](../tests/analytics-signals.test.ts),
      [funding](../tests/gateway-analytics-funding.test.ts),
      [credit isolation](../tests/gateway-promotion-isolation.test.ts),
      [economics](../tests/analytics-economy.test.ts),
      [consent](../tests/analytics-consent.test.ts) and
      [interleaved receipts](../tests/receipt-v3-intervals.test.ts). Exclude
      BYOK and promotions from the paid population. Match the
      [private reports](analytics-data-health.md#acceptance-matrix) by request,
      independently of the channel count.
- [x] **B22-3 · Latency and recovery.** Compare
      [first text and completion](managed-channel-lab.md#first-visible-text-and-model-changes)
      through direct, Iroh, HTTPS and managed paths. Verify
      [matching contexts](../tests/lab/gateway-route-context.test.ts) and twenty
      warm pairs split evenly by order. Match all 21 Gateway captures against
      the local ledger beyond the recent activity page. Across three engines,
      two transports, two clients and two profiles require 504 comparison pairs
      and 252 captures, totaling 25,452 micro-USD. Confirm one opening per
      series, reuse, two distinct sellers on a model change and no third deposit
      on return. Repeat concurrent cancellations, restart and receipt sweeps.
      Test [lost terminal delivery](../tests/buyer-managed-undelivered.test.ts)
      and [non-dispatch](../tests/buyer-managed-release.test.ts) separately.
      Replay [overlapping failures](../tests/lab/channel-execution-failures.ts)
      with llama.cpp, Ollama and the local validator. Require separate prefix
      charges, no stranded verified releases and the same channel on reuse.
      Repeat with a [real engine exit](../tests/lab/channel-engine-restart.ts)
      after both clients see text. Restart the engine on the same endpoint and
      require the next call to reuse the channel with both earlier bills intact.
      Reject stale grouped proofs after the
      [buyer begins closing](../tests/batch-window-decline-native.test.ts).
      Verify that a [proven zero charge](../tests/buyer-managed-timeout.test.ts)
      can release the correct reservation once after a timeout and restart.
      Preserve holds without conclusive proof. Run the
      [16 process interruptions](../tests/lab/channel-crash.ts) with
      `GYBLOS_LAB_CRASH_VALIDATOR=all` in the extended profile. Verify the
      original opening independently before the crash. Separate channel opening
      from the additional wait to prove ownership on restart. Measure
      [rolling pressure](../tests/lab/channel-pressure.ts) separately with 32
      requests in flight and the normal request budget. Reconcile all 96
      requests and the warmup. Contrast the
      [three-minute profile](channel-concurrency-lab.md#h87-with-arrivals-spread-over-three-minutes)
      at 96 arrivals per minute. Report the terminal wait even when all
      responses and balances match. Keep C03 open until its full load and
      latency conditions are met.

The local issuer, funding entries and identities are fixtures. The local
validator uses disposable test tokens. This evidence cannot authorize an
upgrade, a payment, a real signup campaign or performance claims for a seller's
GPU. Use only evidence from the intended installation for the
[live checks](#checks-before-promotion).

## Repeat locally

Use the repository's pinned Node and pnpm in a clean checkout with fresh,
disposable `GYBLOS_HOME` and `GYBLOS_LAB_HOME`. Run from the root. The native
cases require local Iroh sockets and the platform's native binding. Run the
checks without real credentials, seller traffic, funding or deployments.

```sh
pnpm install --frozen-lockfile
node --import tsx --test tooling/gateway-dependencies.test.ts
pnpm gateway:build
pnpm --filter @gyblos/gateway db:check
node --import tsx --test --test-concurrency=1 tests/gateway*.test.ts
node --import tsx --test tests/lab/gateway-workerd.ts
node --import tsx --test tests/lab/gateway-workerd-pool.ts
node --import tsx --test --test-concurrency=1 tests/lab/gateway-scale.ts tests/lab/gateway-cache-view.ts
pnpm channels:check
pnpm typecheck
```

Follow the [shared buyer lab](managed-channel-lab.md) for the Chromium binary,
offline engines and local validator. The scale command above uses a controlled
engine. Enable the real engine and validator together for B22-2. Run the
[interruption and pressure cases](channel-concurrency-lab.md) sequentially.

The product tests use an in-memory database initialized from the Gateway
migrations, a simulated GitHub issuer and ephemeral buyer identities. The
[Worker test](../tests/lab/gateway-workerd.ts) needs the built console and a
loopback socket. It bundles the Worker locally, applies all checked-in Gateway,
promotion and discovery migrations to disposable D1 bindings and checks foreign
keys. Compare the reported migration totals with the SQL files in each store.
Read the individual results, including the native test. A skipped native test
leaves OPEN07 open.

- [x] **OPEN01 · Operator setup.** [Installer](../tests/gateway-init.test.ts)
      emits one private environment and volume per slot, permits an empty
      invitation list with valid slots, keeps credentials out of public settings
      and rejects duplicate IDs, slots without any funding source and operator
      welcome mode. A campaign-only installation requires an explicit buyer
      identity and promotion on every slot.
      [Signer checks](../tests/gateway-promotion-access.test.ts) reject
      malformed and wrong-algorithm keys before OAuth begins. A mixed pool keeps
      its free models and hides claims until the signer works. The
      [connector bundle](../tests/gateway-connector-bundle.test.ts) also checks
      startup and inert imports without launching a real buyer.
- [x] **OPEN02 · GitHub onboarding.**
      [Public access](../tests/gateway-open.test.ts) and
      [OAuth checks](../tests/gateway-web-auth.test.ts) exercise empty
      invitations, concurrent first sign-ins, stable account identity, state,
      PKCE, replay and invalid scopes. Exercise both callback formats, with and
      without GitHub's `iss`. Check the fixture against
      [GitHub's issuer metadata](https://github.com/.well-known/oauth-authorization-server/login/oauth)
      before deployment. Reject a bare origin, other issuers, duplicates and
      unknown parameters before exchanging the code. An invalid pool stops new
      accounts and keeps existing ones. Billing switches do not change public
      access, and [free and paid models](../tests/gateway-free-and-paid.test.ts)
      never fall back to each other. `OPEN_SIGNUP=existing` admits only existing
      accounts. A credit order keeps its public workspace after an invitation.
      With no invitations, disabled access offers no device sign-in. A changed
      workspace rejects stale tabs and credentials. In
      [workerd](../tests/lab/gateway-workerd.ts), two simultaneous local
      sign-ins obtain separate keys and share one Durable Object WebSocket.
      Require public health, authenticated model listings, independent usage,
      rejection of cross-account revocation and HTTP 401 after revocation. The
      OAuth exchange and chat response are simulated. Check actual GitHub and
      the seller path separately before opening registration. Repeat in
      [invitation-only mode](#private-pilot) before a private pilot.
- [x] **OPEN03 · Key and quota isolation.**
      [Two accounts](../tests/gateway-open.test.ts) issue different keys, share
      the same slot, hit one key's daily limit, reject cross-account revocation
      and retain independent Playground and API usage. Revocation blocks the
      next call. Public calls create no managed entries, charges or holds.
      Provider and managed requests with a free-only key fail before dispatch.
      [Policy isolation](../tests/gateway-mask-isolation.test.ts) rejects a
      mismatched account or key before contacting the buyer.
      [Buyer key compatibility](../tests/buyer-api-key-hint.test.ts) checks
      authentication and revocation against an existing version one fingerprint.
- [x] **OPEN04 · Buyer ownership and free offers.**
      [Shared host](../tests/gateway-shared-host.test.ts) checks the slot
      marker, operator identity, key presence, renewal, policy drift, signed
      discovery and both price fields. Only model listing and chat cross this
      bridge. [Worker admission](../tests/gateway-open.test.ts) excludes
      unconfigured models and prevents a free-only slot from advertising welcome
      entries. A slot credential cannot authorize a claim.
      [Identity checks](../tests/buyer-identity-unanswered.test.ts) distinguish
      a missing reply during model listing from a denied identity. Verify the
      seller again on the next question when the original read was unanswered.
      [Queued discovery](../tests/buyer-queued-discovery.test.ts) checks catalog
      renewal while waiting for a busy seller. The next poll fetches a fresh
      listing before using the new Iroh or HTTPS route. A replay stays
      ineligible. The [CLI](../tests/lab/cli-e2e-wait-for-turn.test.ts) holds
      one channel through a 20-second wait and sends the request once. This
      local check does not increase live capacity.
- [x] **OPEN05 · Capacity and cancellation.**
      [Pool tests](../tests/gateway-free-pool.test.ts) and
      [Durable Object tests](../tests/gateway-merchant-bridge.test.ts) cover a
      separate catalog slot, occupancy through hibernation, two active accounts,
      cancellation and reuse, 429 on saturation and 503 on outage. A failed send
      produces a cancellation frame without a second inference. Losing the
      operator login never asks a customer to renew it.
      [Ollama over Iroh](../tests/lab/gateway-ollama-pool.ts) verifies that a
      second buyer cannot exceed a seller's single slot. Expect 429 with
      `limit_reached` under both failover policies. Cancel the first request and
      complete a new one. At two slots the other stream finishes without
      interruption. The
      [channel opening queue](channel-acceptance.md#concurrency-and-cancellation)
      is separate and does not queue a rejected free request.
      [Overlapping catalog reads](../tests/gateway-catalog-read.test.ts) must
      send one list request for 100 concurrent readers, leave the chat slot
      independent, discard stale replies after reconnect and remove the read on
      completion, timeout or last-reader cancellation.
      [Pinned seller admission](../tests/gateway-native-capacity.test.ts)
      distinguishes a confirmed busy response during selection or execution from
      an unreachable peer, another seller, a local failure or a reported partial
      delivery. Verify that no prompt is sent again and the response discourages
      automatic retries.
      [Unread streams](../tests/gateway-stream-disconnect.test.ts) extend
      disconnect coverage to BYOK, dedicated and managed buyers. Verify that
      Activity ends without another read. A managed reservation stays in review
      without approval. A capture in progress completes exactly once before the
      Worker finishes the cancellation task.
- [x] **OPEN06 · Console.** [Shared UI](../tests/gateway-shared-ui.test.ts) and
      [private login](../tests/gateway-login-ui.test.ts) cover method selection,
      key permissions, empty catalogs and stale paid or welcome state. The
      [browser exercise](../tests/lab/gateway-public-browser.ts) requires a
      visible Playground reply and its Activity ID for each account before
      either issues an API key. Follow the
      [localized links](../tests/docs-gateway-channels.test.ts) from the
      documentation home and the coding guide. The
      [local Worker check](../apps/docs/test/redirects.test.ts) verifies the
      public paths and the root document language against the build. A link to a
      translation cannot establish the current language. Verify the live site
      separately.
- [x] **OPEN07 · Native inference and usage.**
      [Native Gateway](../tests/gateway-native.test.ts) runs two public
      identities through one wallet-free buyer and one local Iroh seller.
      Require a JSON result, a completed SSE stream, two buyer access proofs,
      two engine executions and distinct per-owner and per-key usage totals. The
      deterministic engine reports 4 input and 2 output tokens for the first
      account and 6 and 3 for the second. The test injects the bridge and uses a
      local signed buyer session. It does not reach GitHub, Cloudflare or an
      external model. The
      [catalog test](../tests/gateway-native-listing.test.ts) crosses the signed
      expiration without waiting on a timer. Readiness renewal must also refresh
      an expired listing before the next lookup.

## Gateway clients and seller routes

- [x] **CLIENT01 · Common admission.**
      [Gateway clients](../tests/gateway-clients.test.ts) exercise Messages and
      Responses over the Chat Completions admission path. Authenticate before
      parsing the body. Apply the same key, funding mode, limits, cancellation,
      cache totals and request accounting. A managed replay retains its request
      ID and its original capture. A result under review blocks a Codex retry.
      The [bundled Worker](../tests/lab/gateway-workerd.ts) runs all three
      routes through the same Durable Object with two distinct accounts, four
      admissions, cached usage, private summaries and revocation.
      [Buffered replies](../tests/gateway-clients-fallback.test.ts) must emit
      the requested event format without a second dispatch. If conversion fails
      after valid approval, record the usage, capture once and show the delivery
      error. Let another account proceed. Invalid approval remains under review.
- [x] **CLIENT02 · Local agent clients.**
      [Sandboxed clients](../tests/lab/gateway-coding-clients.ts) check one SSE
      response per real CLI, model and key identity, Activity, absence of prompt
      text from the summary, and HTTP 401 on that route after revocation. The
      upstream is synthetic. The clients can declare functions but never execute
      them in this rehearsal. Run the
      [format tests](../tests/gateway-messages.test.ts),
      [stream tests](../tests/gateway-messages-stream.test.ts) and
      [function history tests](../tests/gateway-responses.test.ts) for tool call
      and result translation.
      [Terminal events](../tests/gateway-responses-terminal.test.ts) require an
      explicit finish reason matching the content. Reject a bare stream
      terminator, missing tool indices and partial tool arguments.
      [Managed Chat Completions](../tests/gateway-managed-contract.test.ts)
      passes Pi's ordered text parts to the buyer. Reject an empty array, extra
      fields or mixed media without a hold or dispatch.
- [x] **CLIENT03 · Pinned discovery.**
      [Hosted catalog](../tests/gateway-https-host.test.ts) verifies automatic,
      relay-only and explicit selection, limits pagination and follows a signed
      listing to the configured seller. No discovery or inference before sign-in
      for an account requiring a session. The
      [populated index](../tests/discovery-index-transports.test.ts) retains
      policy on upgrade and publishes only verified routes.
- [x] **CLIENT04 · Shared buyer.**
      [Paid transport](../tests/gateway-buyer-transport.test.ts) sends JSON and
      streamed requests under two spending keys over each of Iroh, HTTPS and
      dual listeners. Require one opening, unchanged channel, two captures and
      two generations. The test uses LiteSVM and local Ollama and
      OpenAI-compatible fixtures. The
      [engine matrix](../tests/lab/gateway-engine-transports.ts) repeats the
      two-key sequence on actual Qwen3 with Ollama, llama.cpp and CPU vLLM.
      Verify the two independent counters, gross channel amounts, retail
      charges, unchanged channel ID and zero held credits for each route. Repeat
      from a cold opening with two independent accounts and a barrier before
      engine execution. Match each request and capture to the correct key and
      owner. Check
      [two or four overlapping admissions](managed-channel-lab.md#local-engine-routes)
      with at most two per account and a single negotiated channel.
      [Per-model limits](../tests/seller-model-transport-capacity.test.ts) apply
      even when the seller omits the global limit.
      [Free transport](../tests/gateway-free-transport.test.ts) checks the final
      seller receipt as well as the stream. Fail on a dropped or failed receipt
      even if the text arrived. The
      [native path](../tests/gateway-native.test.ts) also covers shared Iroh
      buyers.
- [x] **CLIENT05 · Loaded receipt delivery.** The
      [HTTPS and dual seller](../tests/gateway-free-transport.test.ts) cases
      delay a real private receipt flush beyond the original half-second
      deadline, for one third of the two-second exchange budget. Require one
      generation, one verified receipt, zero failures and zero drops. Include an
      undelayed stream on both listeners. The
      [stalled store](../tests/free-receipt-seller.test.ts) keeps the work
      bounded even if the disk never returns. A receipt remains best effort and
      cannot authorize billing. The
      [listener lifecycle](../tests/https-listener-lifecycle.test.ts) checks
      withdrawal, closure and continued service on the healthy sibling.

To repeat CLIENT02 on macOS with `sandbox-exec`, supply the approved versions
from the [lab lockfile](../lab/tools/coding-agents/pnpm-lock.yaml) in a
temporary directory. Set `GYBLOS_SMOKE_CODEX`, `GYBLOS_SMOKE_OPENCODE` and
`GYBLOS_SMOKE_CLAUDE` to the absolute native executable paths. Set
`GYBLOS_SMOKE_PI` to the absolute path to the installed Pi `dist/cli.js`. Use
all four for acceptance. A partial run covers only its chosen clients. Do not
pass provider credentials.

For the [end-to-end engine test](../tests/lab/gateway-agent-engine.ts), also
prepare the
[local model and tokenizer](managed-channel-lab.md#local-engine-routes) and put
`llama-server` on PATH. Use one fresh LiteSVM buyer and one native Iroh seller
per client. Select the sequential profile for clients that advertise tools. The
test requests a one-word answer and runs no tools. Use a 32,768-token context
and a 4,096-token output ceiling. The small transport fixture's 2,048-token
context or 64-token output limit can prevent admission before opening. Keep the
client request unchanged.

```sh
node --import tsx --test --test-concurrency=1 tests/lab/gateway-coding-clients.ts
node --import tsx --test --test-concurrency=1 tests/lab/gateway-agent-engine.ts
node --import tsx --test --test-concurrency=1 tests/gateway-{buyer,free}-transport.test.ts
```

Example with Qwen3-0.6B on llama.cpp and synthetic credit balances. Require one
HTTP 200, one generation, one signed channel increment, one matching Activity
charge and no hold. Revoke the key and require HTTP 401 on its route without a
second generation.

| Client              | API              | Input | Output | Credit charge in microdollars |
| ------------------- | ---------------- | ----: | -----: | ----------------------------: |
| Codex 0.180.0       | Responses        | 5,483 |      7 |                         5,817 |
| OpenCode 2.6.7      | Chat Completions | 6,094 |      7 |                         6,464 |
| Claude Code 2.1.357 | Messages         |   107 |      1 |                           116 |
| Pi 1.11.0           | Chat Completions |   633 |      7 |                           685 |

Recompute both amounts from actual token counts with the
[route formulas](managed-channel-lab.md#local-engine-routes). Client
instructions can change between invocations. The table illustrates context needs
with the specific sandbox settings. These are local measurements with a
simulated identity issuer. They do not exercise external accounts or a full
coding task.

## Per-model offers and shared welcome credit

Run the following checks from the root in an isolated environment with local
sockets available. Use Bash or Zsh for brace expansion. These checks use the two
Workers with local SQLite and synthetic keys. GitHub OAuth responses, campaign
credentials, private bridges and test seller identities are fixtures. Keep this
list synchronized with changes to models, signed fields, claim authorization,
reservation accounting and the seller CLI.

```sh
pnpm --filter @gyblos/gateway --filter @gyblos/free-credits db:check
node --import tsx --test --test-concurrency=2 \
  tests/{control-public-v2,control-quotes-promo,discovery-index-client,discovery-index-offer-history}.test.ts \
  tests/{free-credit*,free-offers,gateway-init,gateway-host,node-config,node-config-schema,node-doctor-engine-limit}.test.ts \
  tests/{seller-offer*,welcome-*,docs-content,gateway-native,gateway-promo*,gateway-shared-host,gateway-open}.test.ts \
  tests/{gateway-shared-ui,gateway-free-pool,gateway-web-auth,free-buyer-http,gateway-login-ui,gateway-merchant-bridge}.test.ts
```

- [x] **MODEL01 · Capacity.**
      [Settings](../tests/seller-offer-capacity.test.ts),
      [runtime](../tests/seller-offers-several.test.ts) and
      [status](../tests/seller-offer-status.test.ts) cover independent offer
      limits, a shared ceiling, release and unchanged defaults. The standard
      automatic ceiling is the sum of offer limits up to 16, counting one per
      unspecified offer. An explicit per-model limit is 1–16. Offers without one
      inherit the shared ceiling, which can be set from 1 to 500. Neither a
      configured ceiling nor a channel width proves GPU throughput.
- [x] **MODEL02 · Campaign budget.** The
      [seller](../tests/free-credits-bounded.test.ts) checks the request against
      a 100,000 microdollar signed ceiling and holds 26 from its private 50,000
      daily budget for a bounded request. After charging 18 it returns the
      unused 8. The credit Worker sees the signed ceiling and retains its own
      reservation until the report. It rejects a private seller limit in the
      reserve payload. An overrun of the seller hold cannot charge an
      undelivered answer.
      [Shared spending](../tests/free-credits-promotion.test.ts) checks restart,
      replay and a desktop and gateway buyer racing for the same seller budget.
- [x] **MODEL03 · Signed discovery.** The
      [public catalog](../tests/seller-offer-catalog.test.ts) keeps two prices.
      The [separate policy](../tests/seller-policy-vector.test.ts) carries
      per-model eligibility and capacity. Check the
      [index](../tests/discovery-index-seller-policy.test.ts) for binding to the
      matching offer. Keep private daily budgets and cache prices out of
      discovery. Require a current opt-in for a promotional request.
- [x] **MODEL04 · User isolation.**
      [Issuer tests](../tests/free-credits-gateway.test.ts) separate the gateway
      issuer from buyer authentication and enforce the account quota.
      [Access](../tests/gateway-promotion-access.test.ts) and
      [account isolation](../tests/gateway-promotion-isolation.test.ts) verify
      explicit claims, simultaneous confirmations, stale previews, buyer
      identity changes, invitations and independent balances across keys. The
      credit Worker receives synthetic seller signatures for accounting.
      Spending 5 microdollars leaves 4,999,995 for one account and 5,000,000 for
      the other. The
      [reservation test](../tests/free-credits-usage-atomicity.test.ts) checks a
      single D1 batch for the reservation and debit, rollback on failure and
      exactly one debit after a lost reply. The
      [race test](../tests/free-credits-usage-races.test.ts) checks duplicate
      use IDs and competing requests against the remaining balance. Free
      requests leave both unchanged, including when the issuer is unavailable.
      The [campaign lab](../tests/lab/gateway-credits-local.ts) uses one issuer
      for claims, reservations and signed reports. Run public mixed and
      campaign-only pools and the private mixed pool. Require two HTTP 402
      responses before confirmation without any reservation, a separate grant
      per account, matching Activity IDs and HTTP 401 after key revocation.
- [x] **MODEL05 · Dispatch and console.**
      [Dispatch](../tests/gateway-promotions.test.ts),
      [native JSON and streaming](../tests/gateway-native.test.ts) and
      [console states](../tests/gateway-promotions-ui.test.ts) cover seller
      consent, single-use local dispatch IDs, cancellation, funding labels and
      existing API key scope. The grant remains reusable across authorized
      calls. Each dispatch ID is single-use.
- [x] **MODEL06 · Live engines on loopback.** In the
      [seller lab](../tests/lab/seller-offers-local.md) Qwen2.5 0.5B on Ollama
      and llama.cpp generated ten output tokens each under limits of one and two
      and a shared limit of two. The eligible llama.cpp request spent 16
      microdollars once. Replaying it caused no further generation or charge.
      Repeat with Qwen3-0.6B on llama.cpp and the original Ollama model. Both
      offers must warm and preserve the one, two and shared two limits. Verify
      the two synthetic byte-based bills against the refund on a fresh local
      validator for each pair. The
      [shared buyer](#independent-real-engine-check) also exercises free and
      promotional offers through the Gateway.
- [x] **MODEL07 · Local channel settlement.** The same lab uses a synthetic byte
      meter. Multiply the UTF-8 byte count of each reply by ten. Check both
      sequential approvals, the final sum and a refund of the original 1,000,000
      units less that sum. Output lengths vary across engines. For example,
      replies of 38 and 34 bytes cost 720 units together and leave 999,280.
      Check the finalized buyer, seller and treasury balances separately.
      CACHE06b uses token prices.

## Cache read pricing

Repeat these checks when changing a rate, usage counter, approval, receipt,
credit report or catalog reader. See [ADR 0103](adr/0103-cache-read-pricing.md),
[ADR 0104](adr/0104-cache-measurement.md) and the
[wire rules](payment-sessions.md#cache-reads). Use the isolated environment from
[Repeat locally](#repeat-locally) with Bash or Zsh. The engine and validator lab
is separate.

```sh
pnpm typecheck
pnpm gateway:build
pnpm db:check
node --import tsx --test tooling/d1-migration-hashes.test.ts
node --import tsx --test --test-concurrency=2 \
  tests/{cached-input,cached-pric*,seller-cache-price,inference-pipeline,engine-contract-*}.test.ts \
  tests/{batch-cache-price,session-blocks*,batch-block-product,batch-block-metering,batch-block-resume,batch-block-sealed-transport}.test.ts \
  tests/{session-block-sealed-product,session-block-sealed-tools,session-block-recovery-mode,session-block-guards}.test.ts \
  tests/{paid-cache-receipts,paid-receipt-policy,paid-session-receipts,receipt-v2-vectors}.test.ts \
  tests/{free-credit*,welcome-*,free-offers,drizzle-migrations}.test.ts \
  tests/{seller-settings,node-config*,buyer-routing-policy,price-guard,control-quotes*,control-vectors,pricing-v2,question-maximum,seller-selection*,control-public-v2,promo-code}.test.ts \
  tests/{desktop-shown-price,desktop-network-catalog-paid,desktop-pick-catalog-reload,discovery-index-offer-history,explorer-offer-price-history,explorer-seller-identity,explorer-offers}.test.ts \
  tests/{buyer-cache-*,buyer-confirmed-listing*,buyer-listing-cli-flags,buyer-listed-price-limits,buyer-responses,buyer-listing-auto-route}.test.ts \
  tests/{gateway-cache-*,gateway-merchant-*,gateway-console,gateway-credits,gateway-promo*,gateway-billing-ui,gateway-managed*,gateway-shared-host,gateway-contract,gateway-host,gateway-native,gateway-free-pool}.test.ts \
  tests/docs-*.test.ts \
  tests/{buyer-auto-cli,desktop-billing-overview,desktop-auto-start,desktop-auto-loopback}.test.ts \
  tests/{free-execution*,free-receipt*,telemetry-port,cached-input-file,buyer-chat-cli*}.test.ts
```

- [x] **CACHE01 · Price per model.** The
      [seller settings](../tests/seller-cache-price.test.ts),
      [arithmetic](../tests/cached-pricing.test.ts) and
      [executable guide](../tests/docs-seller-handbook.test.ts) cover omission,
      explicit zero and the upper bound of the ordinary input rate. Apply fees
      and coupons, then round the combined weighted usage up once. The guide
      example costs 198 atomic units with 4,000 reads and 364 without them.
- [x] **CACHE02 · Reviewed prices.** Keep the third rate off the public
      [price history](../tests/discovery-index-offer-history.test.ts) and
      [desktop listing](../tests/desktop-network-catalog-paid.test.ts). Check
      the [signed quote](../tests/cached-price-quote.test.ts), the
      [buyer's private ceiling](../tests/buyer-cache-price.test.ts) and
      [renewal](../tests/buyer-cache-renewal.test.ts). Managed purchases require
      the reviewed rate, including the difference between an absent rate and
      zero, before reserving a key.
- [x] **CACHE03 · Signed usage.**
      [Inference](../tests/inference-pipeline.test.ts) discounts at most the
      input subset reported by the engine. Ignore an impossible engine counter.
      Reject inconsistent billing evidence.
      [Payment sessions](../tests/batch-cache-price.test.ts) and
      [receipts](../tests/paid-cache-receipts.test.ts) verify the price, count
      and amount, including tampering and legacy omission. For
      [interrupted blocks](../tests/session-blocks-cache.test.ts), only the
      approved prefix is payable. The seller bears any difference until final
      usage is sealed.
- [x] **CACHE04 · Promotional credit.**
      [Signed reservations and reports](../tests/free-credits-cache.test.ts)
      reserve at the regular price, verify the discounted total and release the
      remainder once. A missing report leaves the reservation pending. An
      invalid report, an unsolicited count on an ordinary quote or a changed
      price cannot rewrite the original reservation.
- [x] **CACHE05 · Gateway and clients.** The
      [native buyer](../tests/gateway-cache-pricing.test.ts) verifies approval
      before capture and returns cache usage in JSON and streaming replies. The
      [merchant HTTPS connector](../tests/gateway-merchant-cache.test.ts) relays
      valid reads on live JSON and terminal stream frames and recovers the
      observed subset from its local journal after a restart. Check explicit
      zero, missing or damaged observations and older rows independently. It
      rejects a separate cache rate. Approval is independent of the count.
      [Playground](../tests/gateway-billing-ui.test.ts) submits the reviewed
      rates. The [Worker](../tests/gateway-managed-access.test.ts) refuses a
      stale price before reserving money or contacting a seller, even with an
      unchanged maximum.
- [x] **CACHE06 · Real inference and local Solana.** Use the
      [engine and validator procedure](network-compatibility-cache.md#reproduce-the-local-proof).
      The [test](../tests/lab/cache-policy-local.ts) compares the observed count
      and signed charge against an independent calculation, settles on a private
      validator and checks all three balances. No public network or production
      token is involved. This verifies the reported input subset and its
      arithmetic. Physical GPU cache reuse cannot be inferred from it.

- [x] **CACHE06b · Measurement independent of price.** Run the
      [five offers](managed-channel-lab.md#compare-the-five-offers) once with
      Ollama and once with vLLM. Warm the engine first. Require matching
      positive buyer and seller counts for each offer. Independently calculate
      all four priced approvals on the same channel, check both parties have no
      outstanding reservations and ensure the separate free response leaves both
      balances unchanged. Close the channel and check the finalized balances.
      Both lab cases passed without failures, cancellations or skips.

Ollama used Qwen2.5 0.5B with 287 reads out of 288 input tokens. vLLM CPU used
Qwen3-0.6B with 256 reads out of 267. Net input and output prices were 1 and 2
per million. Compare the measured output length before comparing bills. Each
charge below includes fees and uses synthetic atomic units.

| Net cache rate | Ollama output | Ollama charge | vLLM output | vLLM charge |
| -------------- | ------------: | ------------: | ----------: | ----------: |
| Omitted        |             8 |           317 |           8 |         295 |
| 1              |             6 |           312 |           8 |         295 |
| 0.25           |             8 |            93 |           8 |          95 |
| 0              |             3 |             8 |           8 |          29 |
| Free offer     |             7 |             0 |           8 |           0 |

Each validator run started with a 1,000,000-unit deposit. Ollama's channel
opened in 795 ms, settled 730 and returned 999,270. With vLLM it opened in 565
ms, settled 714 and returned 999,286. These are individual loopback
measurements. They provide no public network or GPU throughput guarantee.

- [x] **CACHE06c · Buyer evidence.** Verify that
      [free](../tests/free-receipt-policy.test.ts) and
      [paid](../tests/paid-cache-receipts.test.ts) receipts bind the observed
      count even when it cannot change the charge. Check ordinary
      [welcome credit](../tests/free-credits-cache.test.ts) consumption with
      reported reads. Check the
      [CLI and buyer APIs](../tests/buyer-cache-usage.test.ts) for a missing
      count, a measured zero and partial and full reads. Reject invalid
      counters. Check terminal usage in streams as well as JSON.
- [x] **CACHE06d · Activity and coverage.** Exercise
      [Gateway storage and summaries](../tests/gateway-cache-activity.test.ts)
      for managed and BYOK traffic. Repeat the
      [three-request example](gateway.md#buyer-cache-metrics) in Activity using
      synthetic data. At 390 and 1,280 pixels in Chrome the request details
      showed 200, 0 and a dash. Both Models and API keys showed 20% with reports
      on two of three requests. All 2,000 input tokens remain in the totals.
      Check the UTC daily summary as well. Never backfill a missing observation
      with zero. A [Chromium check](../tests/lab/gateway-cache-view.ts) repeats
      all three states against the built console at 1,440 pixels.

- [x] **CACHE07 · Preproduction rollout.** Run the
      [D1 preflight](gateway.md#d1-upgrade-checks) separately for
      `apps/gateway`, `apps/free-credits`, `apps/discovery-index` and
      `apps/metrics-collector`. Compare the
      [Collector history](metrics-collector.md#storage) with its own migrations.
      Check the optional private Analytics database separately if enabled. Stop
      on divergence. Obtain separate approval for any remote changes. Upgrade
      the credit Worker and receipt readers first. Check
      [mixed peer negotiation](network-compatibility-cache.md) and the
      [saved session profile](../tests/buyer-window-compatibility.test.ts). The
      signed cache option is independent of the channel window. Verify the
      [local restart matrix](../tests/lab/gateway-cache-rollout.ts) on one
      synthetic deposit. Legacy catalogs keep the two public prices. Run the
      [two-seller rehearsal](../tests/lab/managed-channel-rehearsal.ts) with
      each pair of packaged readers, real local inference, signed charges,
      balances and Activity. Swap the tariff assignments and require both
      directions. Keep production billing and Stripe off throughout.

      **Verified.** The hosted database histories and schemas match Gateway
      `0009`, Credits `0004`, Discovery `0017` and Collector `0021`. All four
      had recovery points. The two approved additions left no outstanding
      credit reservations. Both HEAD and GET on the mainnet collector's
      `/v1/health` returned 200 with `Gyblos-Receipt-Version: 3`.
      On macOS arm64, four [CLI](../tests/lab/channel-cli-reader.ts) and six
      [Desktop](../tests/lab/channel-desktop-reader.ts) offline reader cases
      passed for each pairing of beta 21 with published beta 22 and with the
      candidate. The source matrix on a local validator covered all nine
      buyer/seller pairings and a return to
      beta 21. Thirty generations settled 1,140 synthetic units and returned
      998,860. Each packaged CLI and the return to beta 21 matched all four
      live signed Iroh catalogs and presence records. The 16 comparisons
      preserved the owner, node and two public prices. Qwen had zero input and
      output prices. Three designated credit offers retained nonzero prices.
      Discovery opened no payment channels.

      **Authenticated direct clients.** An isolated operator ran the published
      beta 21 and beta 22 CLI and Desktop buyer services, the candidate, then
      both beta 21 clients again. Each completed one live request to the
      pinned zero-price Qwen seller. Eight distinct receipts passed signature,
      identity and usage checks on both sides. All reported 130 input tokens
      and one output token. The first reported three cached tokens and the
      next seven reported 129 each. Both amounts and fees stayed zero, the
      channel list stayed empty and the temporary device signed out.
      One catalog check lacked the pinned offer. A separate rollback attempt
      returned HTTP 503 with `PINNED_SELLER_REJECTED`. Neither added a receipt.
      The completed rollback used a fresh check of the same seller with
      failover off. These successes do not establish uninterrupted availability.

      **Local reconciliation.** Use the [packaged procedure](managed-channel-lab.md#packaged-readers-on-the-managed-channel).
      Four operations per deposit matched four Activity IDs, D1 captures,
      reopened approvals and [bilateral receipts](../tests/lab/managed-channel-receipts.ts).
      Match the cumulative amount and deposit in each D1 row to the recovered
      approval, signed upper bound and original channel terms. A one-unit
      error in either field must fail even when the channel total is correct.
      For 265 input tokens with 256 cache reads and 32 output tokens, ordinary
      pricing captured 2,515 test micro-USD and approved 2,472 channel units.
      A lower cache rate captured 889 and approved 874. The serial checks used
      copies of those Gateway pools. The CLI versions agreed on the estimated
      refund before settlement, then on the actual refund and stable closure
      time. In both directions, Desktop rejected a lower deposit on the open
      channel and accepted it on the closed channel. The separate run with
      two simultaneous requests checked interval coverage.
      Both roles signed locally. The packaged readers made no payment. In
      six local deposits, 24 requests accounted for 31,935 retail micro-USD.
      The channels settled 31,391 test units and returned 5,968,609 out of
      6,000,000. No holds remained. These totals used 4,920 input tokens and
      579 output tokens. Recompute both ledgers from each actual response.
      Output lengths vary and the two ledgers use different prices.

      **Hosted Gateway.** The [installation procedure](network-compatibility-cache.md#rollout)
      used one temporary key with a two-request cap and no external or
      purchased-credit permissions. Before each call the shared buyer catalog
      showed the pinned Qwen offer as free. JSON and streaming both returned
      200. Each response ID matched exactly one successful Activity row, the
      corresponding detail panel and one D1 record for the test key and owner.
      Each showed 130 input tokens, 129 cached and one output. The two calls
      accounted for 260 inputs, 258 reads and two outputs. There were no
      managed calls, external operations or credit ledger entries during the
      lifetime of the key. Revocation disabled the key and a subsequent models
      request returned 401. The isolated web session signed out.

      **Preproduction evidence.** The [isolated procedure](managed-channel-lab.md#two-seller-preproduction-rehearsal)
      used the operator's GitHub account number from the authenticated CLI,
      a simulated issuer, Better Auth, a disposable D1 and a new Brave
      profile per case. Separate signed catalog and presence reads covered all four
      designated sellers with one slot each. Only the two local Qwen3 0.6B
      replicas generated here. No hosted provider received a priced request.
      CPU vLLM and Ollama each served one alias. Both engines kept their
      caches during recovery. Local peers signed each charge. Packaged readers
      used copies, pairing beta 21 with published beta 22, then beta 21 with
      the candidate. Both CLIs agreed on refunds. Desktop buyer utilities
      checked the deposit rule in both orders before and after settlement.

      Each of four fresh workspaces started empty. A 402 preceded the single
      100 USD test credit. One restricted key alternated sellers across four
      passes. Two replays returned 409 with the original IDs after reopening
      both roles. Each key returned 401 after revocation. All 32 successful
      requests, including 16 streams, matched Activity details, the per-key
      and per-model totals, an ordered hold and capture, a recovered approval
      and a signed receipt pair. No holds remained. Of 8,480 input tokens,
      6,360 had cache evidence on 24 requests and 5,712 were reads.
      The other eight requests intentionally omitted the counter. Calculating
      each bill from usage and the assigned tariff reproduced all debits,
      totaling 57,416 test micro-USD across 1,024 output tokens.

      Eight separate local deposits of 1,000,000 units settled
      56,432 and returned 7,943,568 on solana-test-validator. Finalized
      balances accounted for 54,262 to sellers, 2,162 in protocol fees and
      8 units of rounding in the program treasury. Each seller retained
      its own channel ID through restart. The operation mapping lived in
      the test process. A restart of that whole process is outside this proof.

      **Scope.** The eight direct receipts and two Gateway rows refer to
      separate requests. The hosted proof covers signed zero-price usage and
      unchanged balances. Only the isolated validator exercised nonzero rates.
      Keep the [priced production check](network-compatibility-cache.md#rollout)
      open until mixed packaged clients reconcile signed charges, balances
      and Activity on the intended installation. Retain the private request
      binding during the reservation. Require restart, rollback and both
      tariffs. Do not enable billing to fill the evidence gap.

## Hosted models and seller earnings

Follow [ADR 0105](adr/0105-hosted-model-economics.md), the private
[cost settings](configuration.md#cost) and the
[seller report](running-a-node.md#seller-status). Use the disposable homes above
and a shell with brace expansion. These checks exercise the seller adapters with
synthetic streamed responses. They require no provider account.

```sh
pnpm typecheck
node --import tsx --test --test-concurrency=2 \
  tests/{engine-*,cached-input*,cached-pric*,inference-pipeline,seller-cache-price,seller-settings,node-config*,cli-json,cli-config-replacement}.test.ts \
  tests/{offer-earnings*,offer-profit,seller-offer*,seller-control-network,seller-readiness-*,seller-engine-*,node-status-*,seller-limits}.test.ts \
  tests/{control-quotes*,control-service,promo-code,pricing-v2,control-vectors,request-options-quote,one-tool-call-offer}.test.ts \
  tests/{batch-cache-price,batch-declared*,batch-block-*,session-blocks*,session-block-sealed-*,paid-cache-receipts,paid-session-receipts}.test.ts \
  tests/{free-credit*,welcome-*,free-offers,free-execution*,free-receipt*,telemetry-port,docs-*}.test.ts
node --import tsx --test tooling/adr-index.test.ts tooling/cli-e2e-coverage.test.ts
pnpm --filter @gyblos/docs exec next build --webpack
pnpm docs:test
```

- [x] **HOST01 · Provider opt-in.**
      [Request bodies](../tests/engine-prompt-cache.test.ts) and
      [live offer settings](../tests/offer-profit.test.ts) check that disabled
      engines omit cache controls. For Mistral-compatible chat, the opaque key
      is stable for one buyer peer on one live offer and changes across peers or
      offers. A shared buyer may represent multiple users. With
      `stream_options = false`, require terminal usage even when the extension
      is omitted. An earlier running count cannot complete a bill or supply its
      write and reasoning totals. Anthropic receives only an ephemeral cache
      control.
- [x] **HOST02 · Usage.**
      [Provider counts](../tests/engine-prompt-cache.test.ts) reject
      inconsistent read and write counts. Sum fresh, read and written input
      exactly once. Include separate reasoning and
      [withheld tool output](../tests/engine-cut-tool-call.test.ts) once in
      seller costs. Keep the provider-only extras out of the buyer charge.
- [x] **HOST03 · Cost configuration.** Check
      [rates and rounding](../tests/seller-offer-cost.test.ts),
      [schema bounds](../tests/node-config-schema.test.ts) and
      [CLI redaction](../tests/cli-json.test.ts). With a write cost of USD 0.05
      per million and a 20% target, require a minimum net input rate of 0.0625.
      Keep higher prices and leave prices unchanged without a target.
- [x] **HOST04 · Discounts.**
      [Quote checks](../tests/control-quotes-promo.test.ts) and
      [seller settings](../tests/offer-profit.test.ts) apply the configured
      protocol fee, including a zero fee. Refuse a coupon that drops any rate
      below its floor before consuming the code.
- [x] **HOST05 · Earnings per generation.**
      [Channel and welcome fixtures](../tests/offer-profit.test.ts) give two
      synthetic bills of 34 micro-USDC each and a cumulative approval of 68. The
      seller's share increases by 32 and then 33 micro-USDC. Each request costs
      an estimated 11.50 micro-USD and saves 0.50. Estimated gross profit is
      20.50 and then 21.50 micro-USD. On both hosted adapters the welcome
      example reports two ordinary inputs, two reads, one write and two output
      tokens. Cost is 7.75 micro-USD, savings 1.25 and cash revenue zero. Check
      that missing usage stays missing and a failed local write leaves the
      charge and generation intact.
- [x] **HOST06 · Private report.** Check
      [bounded storage](../tests/offer-earnings.test.ts),
      [seller status](../tests/offer-earnings-status.test.ts) and
      [bilingual examples](../tests/docs-offer-cost.test.ts). Require totals
      over seven UTC days, the latest sample, losses, missing coverage and a
      clear distinction between estimated revenue and settled funds. Check the
      two seller pages and the configuration, CLI and privacy references in both
      languages at 390 and 1,280 pixels.
- [x] **HOST07 · Seller-configured costs.** Verify each model's private
      [`[offers.cost]`](configuration.md#cost) in USD per million tokens.
      [Configuration checks](../tests/seller-offer-cost.test.ts) cover defaults,
      required write rates and optional margin floors. Without a target,
      [two seller configurations](../tests/offer-profit.test.ts) produce the
      same offer. Both use 1 for input and 2 for output. With five input tokens
      including two reads and one write, and two output tokens, the default
      cache costs give 9 micro-USD. Setting reads to 0.25 and writes to 1.25
      gives 7.75 micro-USD. Both samples use the same synthetic net revenue of 8
      micro-USD. The
      [local channel test](../tests/lab/gateway-hosted-reconciliation.ts)
      compares each estimate, bill and signed approval with independent
      expectations. Controlled Mistral-compatible and Anthropic streams cover
      controls off and on, cold and repeated prefixes, a repeated miss, reads,
      writes and extra output. Ten approvals total 564 atomic units on
      `solana-test-validator`. The 1,000,000 test units reconcile to 999,436
      refunded, 542 for the seller, 21 for the treasury and one rounding unit.
      Estimated costs total 90,500,000 pico-USD. These estimates establish
      neither actual provider charges nor realized profit.

### Optional internal invoice reconciliation

This audit is outside the release checklist. It requires no seller action. When
authorized records are available, compare the estimated costs with attributable
usage and invoices from Mistral and Anthropic for the same model and billing
period. Check cold and repeated eligible prefixes with controls off and on,
actual read and write counts and extra output. A repeated prefix alone does not
prove a hit. Record differences and missing data. Keep prompts, credentials and
raw responses private. New commercial API calls require separate authorization.

## Independent real-engine check

Build the console first. Run the
[two-browser lab](../tests/lab/gateway-public-browser.ts) with a temporary home,
`CHROME_BIN` pointing at a Chromium-compatible binary and an isolated Ollama
model store as described in the
[software checks](gateway-code-acceptance.md#verification-procedure). Require
two new workspaces with empty key lists. Follow **Open Playground** on the
initial Overview without a manual refresh. Require visible text, final token
usage and no composer error in both profiles. Check that hiding the answer,
removing the usage indicator or showing an error invalidates the result. Match
the first Activity IDs before creating either key. The elapsed time for the
first reply includes both simulated sign-ins and the full buffered response. It
excludes human authorization and public network latency. Measure those
separately with the two participants. Send three JSON calls in total and two
overlapping streams. Cancel one, let the other finish and send a replacement.
Compare key totals and require one Activity row per expected request ID in each
workspace, independent of display order. Expect 401 after each revocation, empty
financial tables and zero browser profiles after teardown. The separate
[pool test](../tests/lab/gateway-workerd-pool.ts) requires reuse of the
cancelled slot while the other stream is still active.

Run the [two-account lab](../tests/lab/gateway-credits-local.ts) using the
[shared vLLM setup](managed-channel-lab.md#compare-the-five-offers). Two
simulated GitHub identities each claim 5,000,000 microdollars and use one
wallet-free buyer over native Iroh. The bundled Worker runs locally in workerd
with D1, a Durable Object socket and a local credit issuer. Check five
successful calls for the first key and four for the second. Each key must also
record its earlier HTTP 402, making six and five Activity rows respectively. The
campaign-only run has one success and one refusal per key. Verify read totals
and measurement coverage by key, no managed charge and HTTP 401 after each
revocation.

Seven free calls must leave both balances unchanged. For each of the two
campaign calls, use the signed zero read rate and compute
`input - cached input + 2 × output` in microdollars. With 239 input tokens and
128 cached, three output tokens cost 117 microdollars and seven cost 125. These
are examples. Use measured counts even when the first prefix is warm. Match each
charge to its grant through the GitHub claim and the issuer's reservation.
Recheck both balances after each call. Reject a swapped charge even when the sum
is correct. G01 separately covers concurrent paid inference.

Repeat with `GYBLOS_LAB_GATEWAY_BROWSER=1` and `CHROME_BIN` for the same mixed
and campaign-only scenarios. Require each simulated user to open the
model-specific review, cancel it with no grant, then confirm it. Verify the
resulting balance through the existing API session. An independent
[privacy test](../tests/lab/gateway-privacy.test.ts) checks that a browser
privacy signal blocks new optional analytics and still allows withdrawal.

## Private pilot

Phase 4 separates a private deployment from approval for public signup. Keep the
existing invitations. Follow the
[access settings](gateway.md#private-shared-buyers) and keep managed spending,
Stripe and provider permissions off for the trial. The following checks extend
OPEN01–OPEN07 and G03. They do not change the
[rollout requirements](#checks-before-promotion).

**Verified locally**

- **Access.** The [installer](../tests/gateway-init.test.ts) rejects invited
  sharing without a pool or web invitation.
  [Membership checks](../tests/gateway-open.test.ts) reject public identities,
  stale sessions and keys when an invitation is removed. Device invitations
  still require the dedicated buyer.
- **Shared accounts.** [workerd](../tests/lab/gateway-workerd.ts) accepts two
  simulated web invitees on one socket and rejects a third identity. Repeat the
  [real-engine exercise](../tests/lab/gateway-credits-local.ts) with
  `GYBLOS_LAB_GATEWAY_ACCESS=invited` following the
  [lab procedure](managed-channel-lab.md). Seven free calls preserve both
  balances. Two promotional calls reduce only their respective synthetic grants.
  Compare the two per-key totals and cache reads. Expect 401 for each revoked
  key.
- **Two shared buyers.** Run the
  [isolated pair](managed-channel-lab.md#test-two-private-free-buyers). The
  [Worker cases](../tests/lab/gateway-workerd-pool.ts) exercise two keys in one
  workspace and two separate invitees. Interrupt a trial and stop setup of
  another after one key. Verify automatic revocation of just the new keys and
  continued access for an older key. Check the overflow response, catalogue
  access, an interrupted client before headers and during an idle stream, early
  slot reuse and one finalized timing per admitted request. Confirm a
  pre-admission 429 has no request ID or row, and a full-pool refusal after
  admission has an ID and a matching error. Check that keep-alive comments leave
  first output and first token unset. The
  [Iroh and Ollama cases](../tests/lab/gateway-ollama-pool.ts) cover seller and
  engine limits of one and two. At one, keep the first stream active. Check that
  the second buyer itself reports saturation with `safe` and `never` failover.
  Expect an admitted 429 with `limit_reached` on the second key. Cancel the
  first stream and verify a new call from the second key completes. At two,
  require overlapping Qwen generations, one engine abort, a complete peer
  response and a replacement. Match input, output and cache usage. Verify the
  key totals, revocations and empty billing tables.
- **Domain and invitation change.** The
  [old host](../tests/gateway-assets.test.ts) redirects only plain root
  navigation. The [membership test](../tests/gateway-open.test.ts) converts one
  device invitation to web access using the same GitHub ID. Require the original
  history, key and quota, a new free row, denial for an uninvited identity and
  401 on the revoked original key.
- **Dedicated account.** The [device exercise](../tests/lab/gateway-workerd.ts)
  starts without a shared buyer or web OAuth credentials. It cancels a pending
  code and rejects reuse, confirms a second simulated login and uses one
  free-only key. The signed-in catalog labels the model free. Verify the request
  ID, terminal usage, unknown funding segment, empty managed calls table and
  HTTP 401 after revocation. The device issuer and chat response are fixtures.

**Evidence required from each installation**

- **Existing installation.** Check the ordered
  [Gateway migrations](gateway.md#d1-upgrade-checks) through
  `0009_gateway_analytics.sql`, a recovery point and unchanged permissions,
  outstanding reservations and historical usage. Compare the version receiving
  traffic with the approved Worker and connector. Keep the original buyer
  volume.
- **Domain change.** Verify the new console certificate from a browser and the
  buyer host. Check the old root redirect and rejection of old callbacks and
  bridge requests. Confirm the original API base still serves public health and
  protects the catalogue. Use a new session at the new origin.
- **Private sign-in.** Verify the private badge, public health and HTTP 401 for
  unkeyed models and anonymous usage. Use a clean browser for each enabled
  method. For a web invitation, confirm GitHub OAuth returns to the invited
  workspace and a nonmember cannot register. For a device invitation, request
  and cancel a code to check the bridge. The invited owner must confirm a fresh
  code in GitHub for the signed-in test.
- **Deployed inference.** For a free offer, verify the seller pin, signed
  catalog and presence, exact model, variant, quantization and zero prices. For
  Iroh, call `getCatalog` and `getPresence` on the
  [buyer control client](../packages/buyer/src/control.ts) to verify both
  records without requesting a quote. Require a keyed catalog and a generation
  through the deployed Gateway. Match each admitted request ID to its Activity
  row, terminal status and per-key totals. Check the catalog's funding label and
  any grant changes independently. For a dedicated native buyer the Activity
  funding field stays null. Keep that row unclassified. Revoke the test key and
  verify 401. Record the seller transport separately from the API connection.

- **Temporary keys.** Use an authorized, signed-in console for the trial. Let
  the operator complete GitHub sign-in. In the same workspace, create two
  distinct test keys with a daily limit of ten each, external providers off and
  managed spending off. Track each new key by its creation result before
  requesting the next one. Keep the values in memory. Revoke only those keys
  through the console, including on setup failure or interruption. Check each
  against `GET /v1/models` for 401. Verify earlier keys keep their original
  permissions. An aggregate count of active keys cannot prove revocation.
- **Shared concurrency.** Confirm each operator login and connection. Verify
  that the signed offer, seller and engine permit two generations. With two
  free-only keys, require two distinct streams, cancel one while the other runs,
  check its terminal event and issue a replacement. Match request IDs, key
  totals and revocations. Check existing balances and financial tables for
  changes. If the seller admits only one request, report saturation separately
  and leave the simultaneous generation check open. Give each generation its own
  deadline. Confirm text on both streams before cancelling one. Distinguish
  first text from keep-alive comments, and require final usage and the terminal
  event on the surviving stream and its replacement. A client timeout or a
  cancelled response without final usage cannot establish a completed call. For
  a temporary capacity change, check the original signed capacity and engine
  settings again after restoring them.

**Verified in the private free pool**

One invited workspace reached the same pinned Iroh offer through two shared
buyers. Two restricted keys covered the following cases. Check the original
capacity after the trial. Wait for the model to finish its
[readiness check](running-a-node.md#control-queries) and for a fresh catalog
before sending traffic.

| Seller and engine slots | Expected result                                                                           | Matching evidence                                                                                      |
| ----------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| One                     | The busy request returns 429. After cancellation the other key completes a fresh request. | One cancelled stream, one admitted refusal and one success. Only the success has final usage.          |
| Two, temporarily        | Both streams deliver text. Cancel the first, finish the second and reuse the first key.   | Overlapping engine requests, one cancelled stream, two complete streams and matching final usage.      |
| One, restored           | The original seller and engine are running.                                               | Original engine setting, signed seller catalog and presence, one published model slot and zero prices. |

Each of the six request IDs matched one final Activity row and one finalized
timing. Both temporary keys returned 401 after revocation. Per-key totals
matched streamed input, cached input and output. Count cached reads within
input. Keep incomplete usage unknown. No request remained pending and no charge,
order or managed call was created. Compare request intervals independently of
engine totals. The seller can also run short private readiness checks. Engine
traffic alone cannot identify a user's request or a billable event.

Two keys in an invited workspace can demonstrate independent requests and
per-key usage. The public journey still requires two independent identities. An
operator must authorize any change to the credits service separately.

## Checks before promotion

- [x] **Live supply.** In a campaign-only installation verify a signed seller
      opt-in, the configured issuer and the eligible promotional listing. Verify
      that the paid model never appears as free. In an installation offering
      free inference, verify at least one operator-controlled seller publishes a
      signed, pinned zero-price offer. In either case complete operator login on
      every slot. Require a successful keyed `GET /v1/models` with
      `shared: true`, `connected: true` and `loginRequired: false`. Check
      `funding: free` for the zero-price offering or `funding: welcome` after an
      approved claim for a campaign. A health response cannot prove any of these
      conditions.

      **Private pilot evidence.** Both operator slots completed GitHub login.
      With only one slot connected at a time, each served a keyed 200 with the
      three expected flags and the same sole free Qwen listing. The pinned Iroh
      seller's signed catalog and presence matched the configured model and
      zero prices. Repeat the [installation checks](#private-pilot) after a
      change to the seller, slot identities or funding policy.

      **Shared pool evidence.** Two authenticated operator profiles retained
      their distinct identities and volumes through a one-at-a-time update.
      Each returned the pinned free Qwen model and the same three priced
      campaign offers. Direct Iroh checks verified the four signed catalogs
      and live presence records. The discovery policies advertised one slot
      per model. One check stopped on an empty free listing before a restart.
      Both profiles subsequently returned the full set. Recheck a missing
      listing against its live seller before attributing it to capacity.

- [ ] **Live customer journey.** With billing and Stripe off, use two previously
      uninvited GitHub identities in separate clean browsers. Where free offers
      exist, run a Playground chat, issue free-only keys and exercise JSON and
      SSE from separate clients. For campaign-only access, verify that the user
      must confirm a claim first, then follow Live campaign. Compare Activity
      and per-key tokens against each request ID. Cancel one stream and check
      the other can finish. Revoke the test keys and expect 401. For free
      requests confirm no welcome claim, provider request or financial ledger
      entry. Keep only sanitized evidence and record approval before opening
      traffic.

      **Verified.** Public signup is open. At 390 and 1,440 pixels, fresh
      Brave profiles showed the GitHub button and free access. The browser
      reached GitHub. The authorization request used PKCE and the exact
      `app.gyblos.tech` callback. Health returned 200. Anonymous catalog
      and account requests each returned 401. The
      [local browser test](../tests/lab/gateway-public-browser.ts) used two
      simulated identities, two Iroh buyers and Ollama. Both received a first
      answer before key creation. It matched seven requests, six completions,
      one cancellation and two revoked keys.
      An existing operator completed GitHub sign-in in an isolated Brave
      profile and verified two successful free API requests and revocation.
      Both previously uninvited workspaces still need the complete journey
      above, including their own GitHub callbacks.

- [ ] **Live campaign.** After approval, verify reader compatibility, check each
      database history, apply only approved missing migrations and provision the
      separate issuer and authorized operator buyers. Confirm the exact live
      seller/model opt-in and a user-approved claim. Exercise promotional models
      through two GitHub accounts. Include a free offer only if the pool
      provides one. Verify the final balance and signed reports. Keep billing,
      Stripe and automatic fallback off.

      **Verified.** The Gateway has a dedicated issuer and a service binding
      to Credits. Both operator nodes are configured. The campaign digest,
      five designated seller/model pairs, prices and budgets are unchanged.
      Only the three verified priced models are configured on the shared
      slots. The private claim list remains closed pending the two consenting
      users. No promotional request or reservation was made in production
      during setup. In the [local vLLM test](../tests/lab/gateway-credits-local.ts),
      seven free calls preserved both grants. The two priced calls each
      reported 128 cached input tokens and debited 117 and 94 micro-USD
      respectively. Each synthetic grant started at 5,000,000 micro-USD.
      The campaign-only variant also required independent confirmation.
      The two private approvals, live reports and balance checks remain open.

The [managed cases G01–G04](channel-acceptance.md#managed-gateway) have separate
local evidence for the concurrent channel, recovery, BYOK and privacy. They do
not approve rollout. Before upgrading, verify the local migration chain
including the BYOK operation index and obtain approval for any remote migration.
Keep public registration and campaign activation separate from verification of a
private free offer.
