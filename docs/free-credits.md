# Welcome credit

The first 100 eligible GitHub accounts to choose **Claim** receive one USD 5
balance each, valid for 30 days from that action. The default campaign
authorizes up to USD 500 at offer prices, plus the difference on any grant
issued earlier at a higher amount. This is inference credit only. It cannot be
transferred, withdrawn or exchanged for USDC. It opens no payment channel and
does not qualify as paid buyer activity. Exhaustion must never trigger a wallet
charge.

The Worker in `apps/free-credits` serves `https://credits.gyblos.com` from the
`mainnet` environment. Access stays closed until its `CREDIT_CLAIM_ACCESS`
secret allows it ([pilot access](#pilot-access)). The seller switch defaults to
off. Existing free offers are separate.

Billing records the choice in the local buyer profile. Claim selects welcome
credit first. Only an explicit **Switch to USDC… → Use USDC** confirmation
selects wallet payments for future requests. A change never resubmits a request,
opens a channel or authorizes spending above existing limits.

The managed desktop checks the resolved seller node and model before allowing
selection without wallet funds. Its channel chat request carries
`gyblos_welcome_only: true` and no opening intent. The buyer rejects this
request if the buyer reads a different payment choice at admission. The desktop
records a successful answer at zero wallet cost. After an interrupted claim,
even an eligible status can precede a late grant. Billing keeps the explicit
wallet switch available without silently restoring wallet payments, also while
the credit status cannot be read. A Claim that is refused before any place is
allocated returns the buyer to the payment choice saved before it. Any other
failed Claim may have been granted, so credit stays selected until the buyer
explicitly switches; a later status read shows whether it was granted.

## Flow

Desktop and dedicated gateway buyers use the buyer authentication issuer. For
shared gateway buyers see [Shared claims](#shared-claims).

1. Sign-in records the numeric GitHub account ID and creation time. It never
   allocates a place. A signed request to `POST /v1/credits/status` checks
   eligibility or retrieves the remaining balance on the original buyer node.
   Each node ID in Billing links to that seller in Gyblos Explorer.
2. **View offer → Claim**, in **API keys** or **Billing**, sends
   `POST /v1/credits/claim`. Each route requires a refresh token and its own
   buyer node proof. The optional `AUTH_CREDITS` binding passes a short-lived
   signed assertion to `/v1/claims/complete`. The credit Worker receives no
   OAuth code, access token, refresh token or prompt. The node proof and issuer
   assertion both bind the published campaign digest. Changing the amount,
   duration, cap, minimum account age or ordered model and seller pairs requires
   updating the digest in the client and issuer release. A mismatch blocks both
   status and Claim before any place is allocated.
3. Only a signed assertion with `claim: true` allocates a place. The first
   committed claims win. Read the status after an interrupted claim to recover
   the original grant on the same buyer node. The renderer sees only status,
   remaining value and expiry. At expiry, new reservations stop immediately.
   Outstanding reports can still settle.
4. For each use, the buyer signs a use authorization and the designated seller
   signs a reserve authorization over the same use. `POST /v1/grants/reserve`
   with `{ "grant", "use", "useSignature", "sellerSignature" }` debits the
   reservation and answers `{ "useId", "reservedUsdMicros" }`.
5. After serving, the seller signs a report over `useId`, `seller`,
   `inputTokens`, `outputTokens` and, for a [cache reservation](#budget),
   `cachedInputTokens`. The seller sends these fields plus `sellerSignature` to
   `POST /v1/grants/report`. It refunds the unused part once and answers
   `{ "useId", "refundedUsdMicros" }`.

Every route serves HTTPS only, accepts JSON bodies up to 4096 bytes and fails
closed with a static error code when a binding, secret or variable is missing.
The bodies and codes are listed in [Errors](#errors).

## Shared claims

An approved [shared gateway](gateway.md#shared-welcome-credit) may use a
separate Ed25519 issuer for status and explicit claims. The gateway verifies the
GitHub profile and signs the same short-lived assertion with the same campaign
digest. The service binding calls `/v1/claims/complete`. Signing in alone never
allocates credit. The credit service checks GitHub account age without retaining
the account creation timestamp. The account claim, grant amount, expiration and
campaign cap are shared across issuers. The same GitHub account cannot claim
again by changing API keys, nodes or sign-in methods.

Configure `CREDIT_GATEWAY_PUBLIC_KEY` and `CREDIT_GATEWAY_BUYERS` together or
omit both. Use a dedicated public key distinct from the buyer auth and grant
keys. The gateway can issue assertions only for its listed buyer nodes. Buyer
auth cannot issue claims or retrieve status on those nodes. Keep these
identities separate from personal and dedicated buyers. Reserve each gateway
node for this issuer until all its grants expire, even when retiring a slot. The
gateway signing key cannot sign grants. Only the grant signer in this Worker
issues one.

## Seller execution

Only an operator of a designated Mainnet seller can enable the handler with
`GYBLOS_WELCOME_CREDIT=1`. The model and node must match one pair in both
`WELCOME_NODES` and the Worker configuration. Each eligible priced model needs
its own positive daily budget. The optional
[seller policy](discovery-index.md#seller-policy-declarations) declares
eligibility separately from the catalog. A regular paid request uses a payment
channel. A welcome request uses the credit service and creates no USDC transfer.

The release targets `https://credits.gyblos.com`. Verify ownership and routing
before enabling a seller. Keep new claims disabled until acceptance.

On upgrade, opt in separately for each sponsored priced model. The existing
environment switch and designation alone leave every model disabled. After that
model's price, before the next offer, add the following table.

```toml
[offers.promotions]
accepts_gyblos_credits = true
daily_budget_usd = "20.00"
```

Upgrade first and add these keys right after. A seller on `0.1.0-beta.20` does
not know `[offers.promotions]` or `max_concurrent_requests` inside `[[offers]]`
and refuses the file, so remove both before going back to it. While
`GYBLOS_WELCOME_CREDIT=1` is set on a designated seller and none of its
designated models opts in, `gyblos doctor` warns with `CREDITS_NOT_ACCEPTED`.

Before calling reserve, the seller checks the grant signature with
`WELCOME_GRANT_PUBLIC_KEY`, the public key pinned in
`packages/config/src/desktop-login.ts`. It then records the most this request
can cost at the listed prices, from its input tokens and its answer limit, in
the private seller file `promotion-budget-v1.json` under a process lock. The
larger maximum that the buyer signed does not count. Each model has its own
total for the UTC day. Preserve this file across restarts.

The seller returns the whole amount when the service refuses the reservation
(status 400, 402, 403, 409, 413 or 429), because no answer follows, and the
unused part once the service accepts the usage report. A 409 means the use was
already recorded, and the amount counted for its first attempt does not change.
The seller keeps the amount after a timeout, a network failure, a 5xx or an
unreadable answer, because the service may have recorded the use. An amount is
never returned to a later UTC day.

An exhausted budget answers `FREE_EXECUTION_DAILY_CAP_EXHAUSTED`. A corrupt
file, a clock behind the recorded day or a storage failure also blocks credit
use with that code. Ordinary priced requests remain available. The index can
announce configured eligibility while the daily budget is exhausted. The
[declaration](discovery-index.md#seller-policy-declarations) carries neither the
budget nor its balance.

A credit model with a pinned tokenizer, `deepseek-v4.1-flash-1214` and
`qwen4-35b-a3b` today, is recounted like any other offer of that model. Its
seller must run `gyblos tokenizer --model <model>` for each one it serves right
after installing the version that pins it, and then start the seller again: a
seller whose tokenizer is missing does not start. The steps for each kind of
installation are in
[Payment sessions](payment-sessions.md#upgrading-and-downgrading).

The seller verifies the signed quote, buyer node proof, USDC mint and current
listed rates. The Worker reserves the buyer's signed maximum against the grant.
Only the seller tracks the smaller or equal request cost ceiling against its
private daily budget. Neither that budget nor the local hold is a field in the
reserve request. The seller checks the quote deadline and engine readiness again
before generation. Streaming clients receive text as the engine generates it.
Upgrade all designated sellers before the clients because older sellers reject
credit on `gyblos/free-stream/4`. Complete requests still wait for settlement.

On completion the seller reports measured input and output. A final provider
count received with the last fragment survives a failed write. The declared
meter checks visible text, reasoning and tool output, including incomplete
arguments. A truncated tool call never executes: the answer ends as cut by
length, and the report uses the share of the output that is text, as a paid
answer does ([ADR 0057](adr/0057-long-paid-answers.md)). If the connection drops
during that last fragment, the report uses the final count. A declared count is
then held as in a paid bill: the reasoning tokens the provider reports but the
seller did not deliver come off, and the rest is at most what the buyer believes
the delivered text and tool calls hold. The input is at most what the buyer
believes the text it sent holds. The answer's `usage` leaves out the same
tokens, but no diagnostic records it. If no final count is available when an
answer is interrupted, by a disconnect or by an engine failure, the seller
recounts the generated prefix with its local tokenizer, including the fragment
whose write failed. Without a local tokenizer it reports the same
[estimate as a stopped paid answer](adr/0047-stopped-answer-pays-delivered.md),
never above the reservation. A cut before any text refunds the reservation.
After streaming text a report failure preserves the answer and emits a
content-free `CREDIT_REPORT_FAILED` diagnostic. An interrupted report may be
sent once more with the same signature. No reserve or generation is retried. An
unknown reserve result or two unsuccessful reports can leave an outstanding
reservation. Reconcile the use ID with the designated seller before any operator
adjustment. Never assume a missing response means zero use.

## Claim rules

- The GitHub account must be at least `CREDIT_MIN_ACCOUNT_AGE_MONTHS` calendar
  months old (default 6). Age counts from the same day of the month: an account
  created on March 1 is six months old on September 1.
- One lifetime claim per numeric GitHub account id. The campaign counts
  committed claims across all days. Spending the balance never frees a place. A
  single D1 batch inserts the grant, admits the account only below the cap and
  removes an unclaimed grant if the account or campaign is full.
- A missing seller list disables claims. The IP limiter runs before parsing when
  a client IP is available. Without an IP, verified gateway status and claim
  requests share one limit per GitHub account across buyer nodes. Verified buyer
  auth requests use the signed buyer node address instead. The issuer limits
  login traffic separately.
- The grant limiter (`CREDITS_GRANT_LIMITER`, 30 requests per 60 seconds per
  grant id) runs on reserve.

## Budget

One balance covers all eligible models across designated sellers. A use contains
`grantId`, a unique `useId`, `seller`, `modelId`, `inputUsdMicrosPerMillion`,
`outputUsdMicrosPerMillion` and `maxUsdMicros`. The buyer and seller sign the
same use under separate domains. Both paths reserve the signed maximum before
generation, assuming no cache hits.

- Without `cache_usage_v1` in the signed offer, the use and report retain their
  v2 fields and all input costs the ordinary input rate.
- With the option, the use adds `cachedInputUsdMicrosPerMillion`, the quoted
  read rate in millionths of USD per million tokens. It can be zero. An omitted
  read rate in the quote becomes the ordinary gross input rate in the use. The
  corresponding report must include `cachedInputTokens`, either `null` or an
  integer from zero through `inputTokens`. The Worker rejects a report of the
  wrong shape with `INVALID_REQUEST` and leaves the reservation outstanding.

The seller sends `null` when there is no valid measurement. It sends `0` for a
measured zero. Both leave all input at the ordinary rate. For an answer cut
before its final usage, with a read rate in the quote, it sends the whole input
as the count, so a cut answer never costs more than the finished one. Only a v2
report omits the field. The [inference result](payment-sessions.md#cache-reads)
omits unknown reads.

For total input `I`, output `O` and eligible reads `C` (zero for v2 or `null`),
the Worker charges
`ceil(((I - C) × inputRate + C × readRate + O × outputRate) / 1,000,000)` in
millionths of USD. It uses integer arithmetic and the reserved rates, rounds up
once, rejects overages and returns the unused balance once. The designated
seller verifies the quote and reports the counts.

## Grant token

A grant is `gyblos-credit-v2.<payload>.<signature>`. Both fields use base64. The
canonical JSON payload contains `version`, `grantId`, `buyer`, `valueUsdMicros`
and `issuedAt`. The Ed25519 signature covers the domain and payload bytes.

Each signed message is its domain string followed by the canonical JSON of its
value. The domains are:

| Message       | Domain prefix                         | Signed by                             |
| ------------- | ------------------------------------- | ------------------------------------- |
| Grant         | `gyblos/free-credit-grant/v2`         | Gyblos grant key                      |
| Claim         | `gyblos/free-credit-claim/v2`         | Buyer auth or approved gateway issuer |
| Use           | `gyblos/free-credit-use/v2`           | Buyer (the grant's buyer)             |
| Reserve       | `gyblos/free-credit-reserve/v2`       | Designated seller                     |
| Report        | `gyblos/free-credit-report/v2`        | Designated seller                     |
| Cache use     | `gyblos/free-credit-use/v3`           | Buyer (the grant's buyer)             |
| Cache reserve | `gyblos/free-credit-reserve-cache/v1` | Designated seller                     |
| Cache report  | `gyblos/free-credit-report/v3`        | Designated seller                     |

A claim token is `gyblos-claim-v2.<payload>.<signature>`, with the same encoding
as a grant. Its payload fields are `claim`, `offerDigest`, `buyer`, `accountId`,
`createdAt` and `issuedAt`. Timestamps are Unix milliseconds. Assertions expire
after 60 seconds. Each domain string ends with a newline. A signature for one
domain does not verify for another, so a claim token cannot be presented as a
grant or the reverse. A token whose payload is not in canonical JSON is refused
even when its signature matches. The golden vector
`packages/protocol/vectors/free-credit-grant-v2.json` pins the grant bytes and
uses a synthetic test key.

## Configuration

Worker variables. Integers must be plain decimal strings within the range.

| Variable                        | Required | Default                                                                             | Meaning                                                                               |
| ------------------------------- | -------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `CREDIT_AUTH_PUBLIC_KEY`        | yes      | none                                                                                | Base58 public key of the trusted buyer authentication issuer.                         |
| `CREDIT_GRANT_PUBLIC_KEY`       | yes      | none                                                                                | Base58 Ed25519 public key that verifies grants.                                       |
| `CREDIT_GATEWAY_PUBLIC_KEY`     | no       | none                                                                                | Base58 Ed25519 public key for the optional gateway issuer. Requires the buyer list.   |
| `CREDIT_GATEWAY_BUYERS`         | no       | none                                                                                | Unique base58 buyer node addresses, comma-separated. Requires the gateway public key. |
| `CREDIT_DESIGNATED_SELLERS`     | no       | empty                                                                               | Base58 node keys paired by position with CREDIT_MODELS.                               |
| `CREDIT_MODELS`                 | no       | `qwen3.8-flash,deepseek-v4.1-flash-1214,qwen4-35b-a3b,glm-5.2,deepseek-v4-pro-0813` | Unique model identifiers, comma-separated.                                            |
| `CREDIT_GRANT_VALUE_USD_MICROS` | no       | `5000000`                                                                           | Positive grant value for new claims in millionths of USD.                             |
| `CREDIT_GRANT_TTL_DAYS`         | no       | `30`                                                                                | Days from the explicit claim, 1 to 365.                                               |
| `CREDIT_CLAIM_CAP`              | no       | `100`                                                                               | Positive campaign-wide account limit.                                                 |
| `CREDIT_MIN_ACCOUNT_AGE_MONTHS` | no       | `6`                                                                                 | Minimum GitHub account age in calendar months, from 1 to 120.                         |

The mainnet example in `apps/free-credits/wrangler.jsonc` maps each model to the
Ed25519 node key at the same index. Convert the public hex ID to base58 without
changing its bytes. A wallet address cannot identify a node. One node may cover
several models: repeat its key at each index and give the seller one
`[[offers]]` entry per model. `glm-5.2` and `deepseek-v4-pro-0813` share one
node. Credit requests always use reasoning `off`, and the credit does not pay
for hidden reasoning that the provider reports. List only models whose provider
can turn reasoning off, and set the offer's `engine.thinking` when they reason
by default (`enable_thinking` for Alibaba Model Studio); otherwise the seller
pays for those tokens. The configuration test compares every pair with the
desktop offer. Change both together before enabling a different campaign.

The defaults live in `apps/free-credits/src/constants.ts` (`CREDIT_DEFAULTS` and
`CREDIT_LIMITS`).

## Bindings and secrets

| Name                       | Kind         | Notes                                                                                                          |
| -------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------- |
| `CREDITS_DB`               | D1 database  | `gyblos-credits-mainnet`, bound in the `mainnet` environment.                                                  |
| `CREDITS_IP_LIMITER`       | rate limiter | Namespace `42621041` in `mainnet`; `42621039` in the unused default environment.                               |
| `CREDITS_GRANT_LIMITER`    | rate limiter | Namespace `42621042` in `mainnet`; `42621040` in the unused default environment.                               |
| `CREDIT_CLAIM_ACCESS`      | secret       | Absent by default. Set a private list of GitHub account IDs for a pilot or the exact word `public` for launch. |
| `CREDIT_GRANT_PRIVATE_KEY` | secret       | Base64 PKCS#8 Ed25519 private key that signs grants.                                                           |

The rate-limit namespace ids must be checked as unused in the Cloudflare account
before the first deploy.

## Storage

- `credit_grants` stores grant id, buyer address, original and remaining USD
  micros, creation time and expiration time.
- `credit_claims` links numeric GitHub account id to grant id, UTC day and
  creation time.
- `credit_reservations` stores use and grant ids, seller, model, rates, reserved
  and actual USD micros, state and timestamps. The optional rate column
  `cached_input_usd_micros_per_million` distinguishes no cache price (null) from
  free reads (zero). The Worker does not persist raw token counts.

For reconciliation, count each grant once. Sum `reserved_usd_micros` for rows in
state `reserved` and `actual_usd_micros` for those in state `reported`. Only the
latter represents confirmed use. Expired grants can still have unreported
reservations, and their remaining balance cannot fund new requests.

The Worker stores no GitHub login, access token, email address or IP address.
Each authentication issuer passes only a signed assertion to this service.
Invocation logs and traces are off in `wrangler.jsonc`.

## Errors

Every refusal is `{ "error": "<CODE>" }` with the status below.

| Code                                                                                                                                                                                                           | Status |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `CREDITS_UNAVAILABLE`                                                                                                                                                                                          | 503    |
| `HTTPS_REQUIRED`, `INVALID_REQUEST`                                                                                                                                                                            | 400    |
| `BODY_TOO_LARGE`                                                                                                                                                                                               | 413    |
| `UNSUPPORTED_MEDIA_TYPE`                                                                                                                                                                                       | 415    |
| `RATE_LIMITED`, `CAMPAIGN_FULL`                                                                                                                                                                                | 429    |
| `ACCOUNT_TOO_NEW`, `GRANT_EXPIRED`, `INVALID_CLAIM`, `INVALID_GRANT`, `MODEL_NOT_ELIGIBLE`, `BUYER_SIGNATURE_INVALID`, `SELLER_NOT_DESIGNATED`, `SELLER_SIGNATURE_INVALID`, `UNKNOWN_GRANT`, `SELLER_MISMATCH` | 403    |
| `ALREADY_CLAIMED`, `USE_ALREADY_RECORDED`, `USE_ALREADY_REPORTED`                                                                                                                                              | 409    |
| `NOT_FOUND`, `USE_NOT_FOUND`                                                                                                                                                                                   | 404    |
| `BUDGET_EXHAUSTED`                                                                                                                                                                                             | 402    |
| `USAGE_EXCEEDS_RESERVATION`                                                                                                                                                                                    | 422    |

## Pilot access

With the founder's approval, set the credit Worker's secret
`CREDIT_CLAIM_ACCESS` before connecting `AUTH_CREDITS`. Use distinct positive
decimal GitHub account IDs separated by commas, without spaces or leading zeros.
Each must be a safe integer. Never commit the list or put it in logs. Omitting
the secret, an empty entry or any malformed entry disables both status and Claim
for everyone. An excluded account sees the same unavailable response. Sign-in
remains available.

Check that an excluded account cannot claim or see a balance and that a listed
eligible account can claim once. Pilot claims consume real places and start the
same expiry clock. To launch, replace the secret with exactly `public` after
approval. The client and campaign digest stay unchanged. Restore the private
list or remove the secret to close access. This does not revoke issued grants or
disable reservation and reporting. To stop new usage, also drain and disable the
participating sellers while retaining the ability to report outstanding uses.

## Reserve rollout

Coordinate this upgrade with the seller operators. An existing v2 use keeps its
original signature domains and report format. Only a signed offer that selects
`cache_usage_v1` uses the cache reservation and report [domains](#grant-token).
The seller signs the same use as the buyer under the appropriate reserve domain.
Never include a seller's daily budget in that use.

1. With approval, pause new welcome requests on the designated sellers and
   finish outstanding reports. Protect pending reservations. Closing claim
   access alone still allows existing grants to be spent.
2. Check the
   [credit database history](#upgrade-an-existing-credit-service-for-cache-reads)
   and upgrade the Worker that reads both formats first. Update
   [discovery readers](discovery-index.md#seller-policy-declarations) before
   relying on model eligibility. Keep the seller's private budget file across
   upgrades. Updating the Worker alone cannot restore a seller's daily
   allowance.
3. Update the designated sellers, verify each model's opt-in and budget, and
   test a signed reservation and report with synthetic grants in isolation.
   Check concurrent requests at the budget boundary and late reports at UTC
   midnight. For a cache-priced model check a positive read, a report with zero
   cached tokens, a repeated report and a report with an excessive count. Keep
   real claims and usage disabled until separately authorized.
4. For shared buyers, also follow the
   [gateway rollout](gateway.md#shared-welcome-credit). Update clients after
   designated sellers. Preserve pending reports and original buyer homes on
   rollback. A failed reserve must never fall back to a wallet.

## Operator setup

These steps need the founder. None runs from a validation check.

1. After approval, apply the account age migration to the existing `AUTH_DB`
   before deploying buyer auth
   ([why](buyer-auth.md#rollout-and-existing-sessions)). Configure
   `CREDIT_AUTH_PUBLIC_KEY` with the buyer auth public key in base58. Use
   separate keys per environment. Buyer auth binds `AUTH_CREDITS` to
   `gyblos-credits-mainnet`, which routes status and explicit claims to the
   credit Worker. Deploy the credit Worker with `CREDIT_CLAIM_ACCESS` absent or
   set to the pilot list before deploying that binding.
2. Generate an Ed25519 key pair. Store the PKCS#8 base64 private key as the
   secret `CREDIT_GRANT_PRIVATE_KEY` and the base58 public key as
   `CREDIT_GRANT_PUBLIC_KEY`. Set `WELCOME_GRANT_PUBLIC_KEY` to the same public
   key: the configuration test compares both, and sellers refuse grants signed
   with another key until they install a release that carries it.
3. Set `CREDIT_DESIGNATED_SELLERS` to the seller node keys in base58 and verify
   the model list and campaign defaults before enabling claims.
4. `CREDITS_DB` is bound in the `mainnet` environment, so pass `--env mainnet`
   to every D1 command. A new environment needs its own fresh empty database.
   The initial welcome balance migration (`0001`) replaces token columns and
   removes the daily counter. It cannot convert existing balances. Stop if any
   legacy data exists. Apply migrations with `wrangler d1 migrations apply` only
   after founder approval. Never run `push`, `pull` or `introspect` against D1.
5. Confirm the rate-limit namespace ids are free, then deploy the Worker
   (`gyblos-credits`, or `gyblos-credits-mainnet` for the `mainnet` environment)
   and verify its custom domain. Turn on "Always Use HTTPS" for the custom
   domain: the Worker refuses plain HTTP itself, but the redirect belongs to the
   zone.

For a contributor check, `pnpm workers:check` runs a dry-run bundle of the
Worker, and `pnpm credits:db:generate` regenerates the migration from
`schema.ts` (see [code standards](code-standards.md#d1-migrations)).

### Upgrade an existing credit service for cache reads

Remote migrations and deployments each need founder approval. Keep the current
model and seller list, grant keys and campaign digest.

1. Compare the ordered applied filenames in `CREDITS_DB` with the
   [reviewed history](../apps/free-credits/migrations/) using the
   [local check](gateway.md#d1-upgrade-checks). Stop on a mismatch. A populated
   database before `0002_welcome_expiry.sql` needs separate review. The earlier
   balance conversion cannot preserve old token balances and the expiry
   migration cannot infer missing expiration dates.

   An earlier private history may have `0003_credit_usage_totals.sql`,
   `0004_promotion_reservations.sql` or `0005_cache_input_rate.sql`. Preserve
   that history and reconcile its actual schema before any upgrade. The first
   two files add a view and an index. Neither establishes the presence of the
   cache rate. The last adds the same column as the current `0003`. Running both
   would attempt to add it twice. Never rename files or change tracking rows to
   make the histories appear equivalent.

   Record the count and total value of outstanding reservations. For a database
   through `0002`, the only addition for cache pricing is
   [`0003_cache_input_rate.sql`](../apps/free-credits/migrations/0003_cache_input_rate.sql).
   Apply it before updating the Worker. Skip this step if already applied. It
   adds nullable `cached_input_usd_micros_per_million` to `credit_reservations`.
   Existing rows keep `NULL`, which preserves v2 settlement. Never backfill them
   with zero, which means free reads on a negotiated reservation. With new
   requests paused, check the same count and amount after the schema change and
   account separately for any reports that settled while the upgrade was in
   progress.

2. Deploy the Worker that accepts both formats on the existing reserve and
   report routes. Verify that a pending v2 use can still settle, a negotiated
   use can settle at its reserved rate and replay cannot refund either twice.
   Rehearse these checks with synthetic grants and a local database.
3. Only then enable sellers that sign the option and update buyers. Never
   downgrade a failed reservation or report to the other format.

To roll back, first stop new negotiated uses. Retain the migrated schema, the
Worker that reads both formats and each seller's designation until all
outstanding reports have been reconciled. Grant expiry never releases an
unreported reservation. Follow [seller execution](#seller-execution) if a
reserve or report response is lost.

### Changing the model list

A new list changes the campaign digest, which is compiled into the app, the
`gyblos` CLI, buyer auth and the gateway issuer, and computed by the credit
Worker. While they differ, status and Claim are refused and no welcome question
starts, for any model. Each step needs approval:

1. Deploy the credit Worker, buyer auth and any gateway issuer together. From
   then on, builds with the earlier digest cannot claim against the earlier
   list.
2. Push the release tag. One workflow publishes the seller image, the app and
   the `gyblos` npm package when enabled, so the services must already carry the
   new list.
3. Update the seller whose model changed, after its running credit answers
   finish. Until then it refuses credit for the new pair; the other models work,
   provided their sellers already stream welcome answers
   ([Seller execution](#seller-execution)).

Do not update the seller first: the earlier app and services still agree, so an
account could claim for a model that seller no longer covers.

A build with the earlier digest cannot use the credit until it updates. A buyer
who had chosen the credit can use only free sellers in that build until they
choose **Switch to USDC…** in Billing. To pause claims during a rollout,
restrict `CREDIT_CLAIM_ACCESS`. Until access is restored, every account outside
the list also cannot see or spend credit it already claimed, on any model. For a
buyer who had chosen the credit, Billing says that it cannot be checked and
keeps the switch to USDC.

Issued grants name no model, so they cover the new list, and they keep their own
balance and expiry. The app accepts balances up to USD 10 for that reason. A
change of amount applies only to new claims and follows the same steps. Open
reservations still settle while their seller stays designated.

## Known limits

- A report is one D1 batch: the refund and the state change apply together or
  not at all. A failed report leaves the use `reserved`, and a retry refunds it
  exactly once.
- A reserve is one D1 batch: the debit and the reservation row apply together or
  not at all. If the batch commits but its response is lost, the funds stay
  debited under a `reserved` row. A retry is refused as already recorded, and
  the seller's report refunds the unused part.
- When the claim commits but the response is lost, status on the original node
  retrieves the same grant. A second claim never renews the balance.
- Counts and rates come from trusted designated sellers. Reporting zero usage
  refunds the entire reservation.
- The age rule counts the account creation date only. Any account at least the
  configured number of months old passes, including dormant accounts.
- Reserved amounts stay spent when no report arrives. The Worker has no
  reservation deadline. A deadline needs a product decision on late reports.
- Use ids are global: a reservation id is the seller's use id, unique across all
  grants, so a second grant that reuses a use id is refused as already recorded.
  The buyer uses a fresh 128-bit quote request ID for each use.
- The signing domains do not name a network. A grant signed for one deployment
  verifies wherever the same grant key is trusted. A key per network would close
  this; the decision is open.
- Removing a seller from `CREDIT_DESIGNATED_SELLERS` makes its later reports
  fail with `SELLER_NOT_DESIGNATED`, which strands the refunds of its uses until
  it is designated again.
- Rate limits are approximate: Cloudflare rate-limit bindings count per
  location.
