# Free signup credits

This page covers the free-credits Worker, `apps/free-credits` (package
`@gyblos/free-credits`), the first part of issue #1171. A GitHub account can
claim one signup grant. The grant is a token budget, valued in USD, that a buyer
can spend only on a free offer of a Gyblos-designated seller. No USDC moves and
no payment channel is opened. The Worker owns claims and balances; designated
sellers report consumption back to it.

The seller side (honoring a grant on a designated free offer) and the buyer
command (`gyblos buyer`) land in later pull requests. The Worker is not
deployed; deploys, remote D1 migrations and the GitHub OAuth App are founder
actions (see [Operator setup](#operator-setup)).

## Flow

1. `POST /v1/claims/start` with `{ "buyer" }` starts a GitHub OAuth device flow
   with no scopes. The Worker answers with `claimToken`, `userCode`,
   `verificationUri`, `expiresIn` and `interval`. The device code is not in the
   response: it is inside `claimToken`, a token signed by the Gyblos grant key
   that binds the device code to the buyer address. The caller shows the user
   code to the person.
2. The person enters the user code at GitHub's device page.
3. `POST /v1/claims/complete` with `{ "claimToken" }` polls GitHub once. A token
   that does not verify against the grant key is refused with `INVALID_CLAIM`.
   The Worker answers `{ "status": "pending", "interval" }` until the person has
   authorized. Then it reads the account (`GET /user`), applies the claim rules
   and answers `{ "status": "granted", "grant", "expiresAt" }`. The grant is
   bound to the buyer named in the claim token.
4. For each use, the buyer signs a use authorization and the designated seller
   signs a reserve authorization over the same use. `POST /v1/grants/reserve`
   with `{ "grant", "use", "useSignature", "sellerSignature" }` debits the
   reservation and answers `{ "useId", "reservedTokens" }`.
5. After serving, the seller signs a report over
   `{ useId, seller, actualTokens }`. `POST /v1/grants/report` with
   `{ "useId", "seller", "actualTokens", "sellerSignature" }` refunds the unused
   part once and answers `{ "useId", "refundedTokens" }`.

Every route serves HTTPS only, accepts JSON bodies up to 4096 bytes and fails
closed with a static error code when a binding, secret or variable is missing.
The bodies and codes are listed in [Errors](#errors).

## Claim rules

- The GitHub account must be at least `CREDIT_MIN_ACCOUNT_AGE_MONTHS` calendar
  months old (default 6). Age counts from the same day of the month: an account
  created on March 1 is six months old on September 1.
- One claim per GitHub numeric account id, ever. The claim row keeps only the
  numeric id, the grant id and the UTC day of the claim.
- At most `CREDIT_DAILY_CLAIM_CAP` claims are granted per UTC day across all
  accounts (default 50). The slot is taken only after the account checks pass.
  It is released when the claim is refused, when the grant cannot be signed or
  stored, or when the claim row is known not to have been written. While the
  outcome of a failed claim write is unknown, the slot stays taken (see Known
  limits).
- Each grant expires `CREDIT_GRANT_TTL_DAYS` days after issue (default 30).
- The IP limiter (`CREDITS_IP_LIMITER`, 20 requests per 60 seconds per
  `CF-Connecting-IP`) runs before GitHub is called on both claim routes.
- The grant limiter (`CREDITS_GRANT_LIMITER`, 30 requests per 60 seconds per
  grant id) runs on reserve.

## Budget

A grant's budget is
`floor(CREDIT_GRANT_VALUE_USD_MICROS × 1_000_000 / CREDIT_TOKEN_PRICE_USD_MICROS_PER_MILLION)`
tokens, computed with exact integer arithmetic. For example, the default 10 USD
grant (`10000000` micros) at a designated offer priced at `5000000` micros per
million tokens gives `2000000` tokens.

The price is a required variable with no default. When it is missing or invalid,
the Worker fails closed and no claim is granted. A configuration whose budget is
below 1 token or above 1,000,000,000,000 tokens also fails closed.

## Grant token

A grant is `gyblos-credit-v1.<payload>.<signature>`, where `<payload>` is the
base64 of the canonical JSON of the payload and `<signature>` is the base64
Ed25519 signature. The payload fields are `version`, `grantId`, `buyer`,
`budgetTokens`, `valueUsdMicros`, `priceUsdMicrosPerMillionTokens`, `issuedAt`
and `expiresAt`.

Each signed message is its domain string followed by the canonical JSON of its
value. The domains are:

| Message | Domain prefix                   | Signed by                 |
| ------- | ------------------------------- | ------------------------- |
| Grant   | `gyblos/free-credit-grant/v1`   | Gyblos grant key          |
| Claim   | `gyblos/free-credit-claim/v1`   | Gyblos grant key          |
| Use     | `gyblos/free-credit-use/v1`     | Buyer (the grant's buyer) |
| Reserve | `gyblos/free-credit-reserve/v1` | Designated seller         |
| Report  | `gyblos/free-credit-report/v1`  | Designated seller         |

A claim token is `gyblos-claim-v1.<payload>.<signature>`, with the same encoding
as a grant. Its payload fields are `buyer` and `deviceCode`. Each domain string
ends with a newline. A signature for one domain does not verify for another, so
a claim token cannot be presented as a grant or the reverse. A token whose
payload is not in canonical JSON is refused even when its signature matches. The
golden vector `packages/protocol/vectors/free-credit-grant-v1.json` pins the
grant bytes and uses a synthetic test key.

## Configuration

Worker variables. Integers must be plain decimal strings within the range.

| Variable                                    | Required | Default    | Meaning                                                                |
| ------------------------------------------- | -------- | ---------- | ---------------------------------------------------------------------- |
| `CREDIT_GITHUB_CLIENT_ID`                   | yes      | none       | Client id of the GitHub OAuth App with device flow enabled.            |
| `CREDIT_GRANT_PUBLIC_KEY`                   | yes      | none       | Base58 Ed25519 public key that verifies grants.                        |
| `CREDIT_DESIGNATED_SELLERS`                 | no       | empty      | Comma-separated base58 seller addresses allowed to reserve and report. |
| `CREDIT_TOKEN_PRICE_USD_MICROS_PER_MILLION` | yes      | none       | USD micros per million tokens of the designated free offer.            |
| `CREDIT_GRANT_VALUE_USD_MICROS`             | no       | `10000000` | Grant value in USD micros (10 USD).                                    |
| `CREDIT_GRANT_TTL_DAYS`                     | no       | `30`       | Grant lifetime in days, from 1 to 365.                                 |
| `CREDIT_DAILY_CLAIM_CAP`                    | no       | `50`       | Claims granted per UTC day across all accounts.                        |
| `CREDIT_MIN_ACCOUNT_AGE_MONTHS`             | no       | `6`        | Minimum GitHub account age in calendar months, from 1 to 120.          |

The defaults live in `apps/free-credits/src/constants.ts` (`CREDIT_DEFAULTS` and
`CREDIT_LIMITS`).

With an empty `CREDIT_DESIGNATED_SELLERS`, no seller can reserve, so grants
exist but cannot be spent.

## Bindings and secrets

| Name                       | Kind         | Notes                                                                      |
| -------------------------- | ------------ | -------------------------------------------------------------------------- |
| `CREDITS_DB`               | D1 database  | Not in `wrangler.jsonc` yet; the founder creates the database and binding. |
| `CREDITS_IP_LIMITER`       | rate limiter | Namespace `42621030` (production) and `42621032` (`mainnet`).              |
| `CREDITS_GRANT_LIMITER`    | rate limiter | Namespace `42621031` (production) and `42621033` (`mainnet`).              |
| `CREDIT_GRANT_PRIVATE_KEY` | secret       | Base64 PKCS#8 Ed25519 private key that signs grants.                       |

The rate-limit namespace ids must be checked as unused in the Cloudflare account
before the first deploy.

## Storage

- `credit_grants`: grant id, buyer address, budget, remaining tokens, expiry and
  creation time.
- `credit_claims`: GitHub numeric account id, grant id, UTC claim day and
  creation time.
- `credit_daily_claims`: UTC day and the number of claims granted that day.
- `credit_reservations`: reservation id, grant id, seller address, reserved and
  actual tokens, state (`reserved` or `reported`) and timestamps.

The Worker stores no GitHub login, access token, email address or IP address.
The device flow access token is used for one request to read the account and is
not stored. GitHub keeps the OAuth authorization until the person revokes it in
their GitHub settings. Invocation logs and traces are off in `wrangler.jsonc`.

## Errors

Every refusal is `{ "error": "<CODE>" }` with the status below.

| Code                                                                                                                                                                                                      | Status |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `CREDITS_UNAVAILABLE`, `GITHUB_UNAVAILABLE`                                                                                                                                                               | 503    |
| `HTTPS_REQUIRED`, `INVALID_REQUEST`                                                                                                                                                                       | 400    |
| `BODY_TOO_LARGE`                                                                                                                                                                                          | 413    |
| `UNSUPPORTED_MEDIA_TYPE`                                                                                                                                                                                  | 415    |
| `RATE_LIMITED`, `DAILY_LIMIT_REACHED`                                                                                                                                                                     | 429    |
| `ACCOUNT_TOO_NEW`, `ACCESS_DENIED`, `INVALID_CLAIM`, `INVALID_GRANT`, `GRANT_EXPIRED`, `BUYER_SIGNATURE_INVALID`, `SELLER_NOT_DESIGNATED`, `SELLER_SIGNATURE_INVALID`, `UNKNOWN_GRANT`, `SELLER_MISMATCH` | 403    |
| `ALREADY_CLAIMED`, `USE_ALREADY_RECORDED`, `USE_ALREADY_REPORTED`                                                                                                                                         | 409    |
| `DEVICE_CODE_EXPIRED`                                                                                                                                                                                     | 410    |
| `NOT_FOUND`, `USE_NOT_FOUND`                                                                                                                                                                              | 404    |
| `BUDGET_EXHAUSTED`                                                                                                                                                                                        | 402    |
| `USAGE_EXCEEDS_RESERVATION`                                                                                                                                                                               | 422    |

## Operator setup

These steps need the founder. None runs from a validation check.

1. Create the GitHub OAuth App with device flow enabled. Set
   `CREDIT_GITHUB_CLIENT_ID`.
2. Generate an Ed25519 key pair. Store the PKCS#8 base64 private key as the
   secret `CREDIT_GRANT_PRIVATE_KEY` and the base58 public key as
   `CREDIT_GRANT_PUBLIC_KEY`.
3. Set `CREDIT_TOKEN_PRICE_USD_MICROS_PER_MILLION` and, once a designated free
   offer exists, `CREDIT_DESIGNATED_SELLERS`.
4. Create the D1 databases and add the `CREDITS_DB` binding. Apply migrations
   with `wrangler d1 migrations apply` only after founder approval. Never run
   `push`, `pull` or `introspect` against D1.
5. Confirm the rate-limit namespace ids are free, then deploy the Worker
   (`gyblos-credits`, or `gyblos-credits-mainnet` for the `mainnet` environment)
   and decide its route. Turn on "Always Use HTTPS" for the custom domain: the
   Worker refuses plain HTTP itself, but the redirect belongs to the zone.

For a contributor check, `pnpm workers:check` runs a dry-run bundle of the
Worker, and `pnpm credits:db:generate` regenerates the migration from
`schema.ts` (see [code standards](code-standards.md#d1-migrations)).

## Known limits

- A report is one D1 batch: the refund and the state change apply together or
  not at all. A failed report leaves the use `reserved`, and a retry refunds it
  exactly once.
- A reserve is one D1 batch: the debit and the reservation row apply together or
  not at all. If the batch commits but its response is lost, the tokens stay
  debited under a `reserved` row. A retry is refused as already recorded, and
  the seller's report refunds the unused part.
- A claim write that fails after its row commits is answered with the grant in
  the same request: the Worker reads the claim row back and returns the grant it
  names. If the response is lost on the network after success, a retry is
  refused as `ALREADY_CLAIMED`, and the grant is not issued again. Whether to
  re-issue to the same buyer is a product decision.
- If a claim write fails and its read-back also fails, the reply is 503 with no
  grant. If the write had committed, the account is claimed and a retry is
  refused as `ALREADY_CLAIMED`. If it had not, the signed grant stays in
  `credit_grants` with no claim and no token, and a retry starts a new claim. In
  that case the daily slot also stays taken, so the cap counts one claim too
  many. No token is delivered twice.
- The seller reports `actualTokens` itself, and the Worker cannot check it.
  Reporting 0 refunds the whole reservation. A single use is capped at 1,000,000
  tokens.
- The age rule counts the account creation date only. Any account at least the
  configured number of months old passes, including dormant accounts.
- Starts and polls share the IP limit. Each claim makes one start and at least
  one poll, so 20 requests per minute per location allow about 12 polls at the
  5-second interval.
- Reserved tokens stay spent when no report arrives. The Worker has no
  reservation deadline. A deadline needs a product decision on late reports.
- Use ids are global: a reservation id is the seller's use id, unique across all
  grants, so a second grant that reuses a use id is refused as already recorded.
  Scoping ids to the grant needs the grant id in the seller's report and is part
  of the seller pull request.
- The claim token is a bearer value until it is completed. Whoever holds it can
  complete the claim, but the grant always goes to the buyer named inside it.
- Phishing residual: someone can start a claim naming their own buyer address
  and ask a person to enter the user code. The claim then goes to that buyer,
  for the account that entered the code. The one-claim-per-account rule, the age
  rule and the daily cap bound this. Whether to add another control is a founder
  decision.
- The signing domains do not name a network. A grant signed for one deployment
  verifies wherever the same grant key is trusted. A key per network would close
  this; the decision is open.
- Starts are not budgeted globally: the IP limiter counts per location, and no
  global budget bounds calls to GitHub's device endpoint.
- Removing a seller from `CREDIT_DESIGNATED_SELLERS` makes its later reports
  fail with `SELLER_NOT_DESIGNATED`, which strands the refunds of its uses until
  it is designated again.
- Rate limits are approximate: Cloudflare rate-limit bindings count per
  location.
