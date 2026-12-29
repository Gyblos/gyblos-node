# Run a private Gyblos gateway

One Cloudflare Worker serves the console, an OpenAI-compatible Chat Completions
API and Better Auth sessions. The smallest installation uses GitHub web sign-in
and the customer's own provider key (BYOK). It needs no buyer process. Managed
models add a shared operator buyer. Free models and welcome credit require a
dedicated buyer per participating account. See
[ADR 0098](adr/0098-hosted-gateway.md) for the original dedicated setup and the
[app layout](../apps/gateway/README.md).

This is an invitation-only pilot. The operator handles requests in transit and
can decrypt connected provider credentials. Review the
[privacy disclosure](../apps/docs/content/docs/reference/data-and-privacy.mdx#gateway)
and run a small trusted installation first. The existing desktop and CLI buyers
continue to run locally and have separate identities, keys and histories.

The [optional managed setup](#managed-inference) adds a shared paid buyer.
Existing invitations, provider connections and API keys never opt in to spending
credits automatically. You can run the entire installation below with credits
disabled.

## Choose how people sign in

There are two invitation types. You can mix them in one deployment. Give each
GitHub ID exactly one invitation.

| Invitation          | Sign-in            | Available routes                                                        | Buyer infrastructure                            |
| ------------------- | ------------------ | ----------------------------------------------------------------------- | ----------------------------------------------- |
| `managedOnly: true` | GitHub web OAuth   | BYOK and configured `managed/` models                                   | No per-user buyer or bridge secret              |
| Default             | GitHub device code | The same routes, plus available free offers and eligible welcome credit | Dedicated buyer and bridge secret per GitHub ID |

A web invitation leaves credit spending off. The operator must separately enable
[managed inference](#managed-inference) and the customer must authorize
spending. All account types use the same API key permissions. Adding managed
capacity does not add free models to web invitations.

The invitation list is a Worker secret. The installer checks the serialized
`ACCOUNTS` value against an 8,192-byte limit. Keep the pilot small. Thousands of
accounts would require an invitation store outside the Worker bindings.

### GitHub web sign-in

For any web invitations, use a dedicated GitHub OAuth App for the console. Set
its callback to `https://<console-host>/api/auth/github/callback` on the console
origin, even when the API uses a different host. Supply `GITHUB_CLIENT_ID` and
`GITHUB_CLIENT_SECRET` separately as Worker secrets. The installer does not
create these credentials. Keep them off the buyer host, out of browser assets
and out of the installation plan.

The console reads the available methods from `GET /api/console/device`. Web
sign-in requires both OAuth bindings and at least one web invitation. To start
it, the console sends an empty JSON object (`{}`) to `POST /api/console/github`
and navigates to the returned authorization URL. Better Auth handles OAuth state
and PKCE. Keep these calls on the console origin.

The callback checks the numeric ID from GitHub's `/user` response against web
invitations. A matching handle alone cannot grant access. The Worker requests no
email or private repository access, rejects tokens with additional scopes and
discards the token after checking identity. Device invitations continue to use
their node-bound sign-in and cannot sign in through this callback.

## First installation

Use the repository's Node and pnpm versions, a Cloudflare account with D1,
Workers, SQLite-backed Durable Objects, rate limiting and a zone for custom
domains. Agree on who can administer the database and Worker. All remote actions
in a Gyblos environment require the founder's approval. Independently hosted
deployments need their own account owner's approval.

For device invitations, add a Linux Docker host with Compose v2 and persistent
storage. Permit outbound HTTPS, WSS and native Iroh traffic. The connector
publishes no port. A Durable Object routes each account's requests to its
dedicated outbound connection. A web-only BYOK installation skips this host.

1. Install the workspace, build the console, check the Worker and exercise
   synthetic contracts from the repository root.

   ```sh
   pnpm install --frozen-lockfile
   pnpm gateway:build
   pnpm --filter @gyblos/gateway exec wrangler deploy --dry-run
   node --import tsx --test tests/gateway*.test.ts
   ```

2. Choose an unused Worker name, an empty D1 database with the same name and
   unused DNS names. Check that these resources are free before proceeding. With
   Wrangler authenticated to the correct account, create the database. The
   example below uses `my-inference-gateway`.

   ```sh
   pnpm --filter @gyblos/gateway exec wrangler d1 create my-inference-gateway
   cp apps/gateway/gateway.example.json apps/gateway/gateway.private.json
   ```

3. Edit the local copy `gateway.private.json` created in step 2. Keep it
   private.

   | Field                    | Meaning                                                                                                                        |
   | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
   | `name`, `databaseId`     | The new Worker and D1 name and the UUID from the create command                                                                |
   | `consoleHost`, `apiHost` | Bare HTTPS hostnames in your zone, without a path or scheme. They may match.                                                   |
   | `accounts`               | A nonempty list of unique GitHub handles and verified numeric IDs as decimal strings. Set `managedOnly: true` for web sign-in. |
   | `sellers`                | Exact free offers you control or trust. Use one model ID per entry. Leave empty for connected providers only.                  |
   | `welcome`                | Leave false unless you are operating a deployment approved for the existing Gyblos campaign.                                   |

   When every invitation uses web sign-in, you can omit `sellers` and `welcome`.
   For example, the following `accounts` array generates the same JSON array in
   the `ACCOUNTS` Worker secret, without a `secret` field. Replace the sample
   identity with the verified public ID and login of your invitee.

   ```json
   [{ "id": "123", "login": "octocat", "managedOnly": true }]
   ```

   For a device invitation, omit `managedOnly`. If at least one account uses the
   device flow, supply both `sellers` and `welcome`. Use `[]` and `false` when
   no free listings or welcome campaign are enabled.

   An entry in `sellers` has this shape. Replace the example with your signed
   listing. Use the full lowercase 64-hex node ID. Match the variant and
   quantization exactly, including nulls.

   ```json
   {
     "id": "qwen3-0.6b",
     "node": "<your-free-seller-node-id>",
     "variant": null,
     "quantization": "Q4_K_M"
   }
   ```

   The buyer still verifies the seller identity, catalog, capabilities, data
   policy and quote at execution. A listing alone does not prove availability. A
   zero-price rule requires zero input price, output price and maximum charge.
   The host checks the pin again on the winning quote. Model IDs with a slash
   identify explicit managed or external routes.

4. Generate settings once from the repository root.

   ```sh
   pnpm gateway:init
   ```

   This reads the private plan and the checked-in Worker template and creates
   `apps/gateway/wrangler.private.jsonc` and a private
   `apps/gateway/.wrangler/pilot/` directory. The directory contains
   `secrets.json`. Only device invitations generate a bridge secret and a
   `buyer-<id>.env` file. Their services appear in `compose.json`. A web-only
   installation generates no Compose file or buyer environments. The command
   refuses to overwrite existing settings. Back up the generated files encrypted
   and restrict the private directory to the operator. Wrangler's cache is
   disposable only after these files are secured. Keep all these files out of
   version control, build contexts, logs and chat. Review the routes, D1 name
   and database ID before deployment.

5. Apply the checked-in Drizzle migrations only to the new D1 database. Deploy
   the Worker from the application directory. For web sign-in, include the
   [two additional OAuth secrets](#github-web-sign-in) in your private Worker
   secret provisioning process before inviting users.

   ```sh
   cd apps/gateway
   pnpm exec wrangler d1 migrations apply my-inference-gateway --remote --config wrangler.private.jsonc
   pnpm exec wrangler deploy --config wrangler.private.jsonc --secrets-file .wrangler/pilot/secrets.json
   ```

   `AUTH_SECRET` signs Better Auth cookies. `BYOK_MASTER` is an independent
   base64-encoded 32-byte AES key. `ACCOUNTS` is a JSON string with one login,
   numeric ID and either `managedOnly: true` or a random bridge credential
   (`secret`) per invitation. The Worker keeps those values out of public
   assets. Better Auth's generic management endpoints are not mounted.

6. Skip this step if every invitation uses web sign-in. For device sign-in,
   build the dedicated image on the buyer host from the repository root. Only
   transfer the Compose file and the required per-buyer environment files to a
   private directory on the host via your secure provisioning process. Keep
   `secrets.json` and Cloudflare credentials off the host. Run the last two
   commands in that private directory.

   ```sh
   docker build -f apps/gateway/Dockerfile -t gyblos-gateway-host:local .
   docker compose -f compose.json config --quiet
   docker compose -f compose.json up -d
   ```

   Never print the resolved Compose config or inspect environment variables in
   logs. Each service uses a read-only root, a named volume at `/data`, a
   temporary directory, a non-root user and a single account. It connects to the
   console host at `/internal/host` over WSS. Its private buyer home must start
   empty. The buyer creates a non-payment node identity and refuses a home for
   another GitHub ID or a buyer wallet. Never attach an existing role directory,
   payment journal or personal home.

## Verify the installation

- Request `GET /v1/health` on the API origin or `GET /health` on the console
  origin without credentials. Both return HTTP 200 with `{"ok":true}` when the
  Worker responds. Neither checks a buyer, a seller or a provider. On separate
  hosts, the API hostname exposes only `/v1/`. A plain-text 403 with
  [Cloudflare error 1010](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-1xxx-errors/error-1010/)
  on this public check indicates a client rejection at the edge. Check the
  response type before diagnosing a Gyblos key or provider permission.
- Open the console in a browser. Its HTML requests `no-transform` to prevent
  proxy-injected scripts. Verify that no third-party scripts appear on the
  sign-in page and that the script policy still allows only the same origin.
- Listing models is free and does not use a chat request. `GET /v1/models`
  requires a Gyblos API key to select the account and its allowed models. Verify
  that a request without a key returns HTTP 401.
- For web access, use **Continue with GitHub** with an invited account. Verify
  the callback returns to the console and **Gateway online** appears. Create a
  key with both optional permissions off and list models with it. Expect HTTP
  200, `"buyer": false` and an empty catalog. Web access never includes free or
  welcome models. A provider-only installation needs no test chat.
- For device access, choose **Use a device code for free models** when both
  options appear. Otherwise **Continue with GitHub** starts the device flow.
  Return to the same tab after confirming the code. The connector checks the
  numeric account against the node-bound buyer session. Try a free model if
  available and match the response's `x-request-id` to the entry in Activity.
- Use the [client guide](../apps/docs/content/docs/buyers/gateway.mdx) with your
  API host. Check the daily allowance on Overview and switch between 7 and 30
  UTC days. Revoke the test key and verify it returns 401. Never log the key or
  request body.
- When a model leaves the catalog, verify that Playground keeps the draft
  readable and blocks sending. Refresh data to check availability without
  reloading the page. Switching models or accounts clears local chat state.
  Verify sidebar navigation with an enlarged browser font as well as at the
  default size.
- A provider connection is saved without a test request. Use a dedicated
  provider key with an issuer-side spending limit. Any live provider chat can
  incur charges. Explicitly enable external access only on the keys that need
  it. A provider charge is separate from the Gyblos market.

## Limits and behavior

- `GET /v1/models` and `POST /v1/chat/completions` accept a Gyblos bearer key.
  Each catalog entry identifies its `funding` as `free`, `welcome`, `credits` or
  `byok`. For web accounts the response includes `"buyer": false`. The list
  reports whether a dedicated buyer is `connected`. The `loginRequired` flag
  refers to the device sign-in for that buyer. Neither field measures managed or
  BYOK availability. The browser scopes its actions to the numeric account ID it
  loaded and discards local workspace state when that identity changes in
  another tab. The small Chat Completions subset accepts text conversations and
  forwards supported tool fields to the chosen model. Streaming uses SSE. The
  dedicated connector has one native execution slot. Two admitted chats may be
  active per account. Each request has a 225-second deadline. Input is bounded
  at 512 KiB and responses at 4 MiB. Request at most 4,096 output tokens. The
  default is 512. Send a positive integer for at most one of `max_tokens` and
  `max_completion_tokens`. Explicit `null` values are invalid. Model, seller and
  credit constraints may lower the limit.
- There are 16 active keys per account, 100 daily requests by default per key
  and 250 per account including Playground. An atomic D1 reservation checks
  ownership, revocation and limits before dispatch. An admitted failed or
  cancelled request still consumes one slot for the UTC day. Key limits count
  requests. They do not impose a dollar limit on spending or on a provider
  invoice.
- A gateway error response carries `x-should-retry: false` to discourage
  duplicate submissions. This is a nonstandard SDK hint. It cannot prevent
  retries when a response never arrives. Disable automatic retries in clients
  and check the outcome before resending. HTTP 429 distinguishes `limit_reached`
  for gateway or buyer admission, `seller_token_limit` for confirmed free token
  limits and `provider_rate_limited` for external limits. Only known buyer error
  codes are translated. Upstream error bodies are never copied into a client
  error.
- The optional [welcome credit](free-credits.md) is an explicit one-time claim
  on an eligible account. A disabled campaign or a credit tied to another buyer
  cannot authorize a request here. The gateway caps a welcome quote at USD 0.10
  and the remaining campaign balance. **Providers → Welcome credit** displays
  the remaining USD balance with up to six decimal places so that usage below
  one cent stays visible. Direct provider requests use `openai/<model>`,
  `openrouter/<model>` or `anthropic/<model>` and the configured model must
  match exactly. One model is configured per provider. A request never falls
  back across providers or funding methods.
- The Worker stores no conversation content in D1. It stores Better Auth session
  data, key records, encrypted connections, key and model usage, request IDs,
  HTTP outcomes, duration and time to first token. Unknown counts stay null. The
  dashboard shows 30 UTC days, the most recent 80 requests and up to 80 groups
  in each breakdown. Hourly cleanup prunes old request metadata, revoked keys
  after the history window and expired sessions, and marks overdue requests
  interrupted. The financial ledger survives this cleanup. A timeout alone
  cannot release a hold. Infrastructure backups have a separate lifecycle.
  Connector diagnostics use bounded codes. Do not enable request logging or
  trace payload capture.

### Optional inference performance

Keep `INFERENCE_METRICS` unset by default. After an approved gateway D1
migration through `0005_inference_timings`, set it to `1` on the Worker to
collect and show the account report. Unset it to stop collection and hide the
panel. Existing rows age out with the 30 UTC day request window. The scheduled
cleanup also prunes daily access counters. Verify both tables after cleanup.

The
[measurement contract](gateway-analytics-plan.md#phase-2-measure-inference-consistently)
describes version 1. Each admitted completion schedules one best-effort write.
Authenticated model lists and pre-admission refusals increment separate daily
counters. The console summary reads the account window and access totals in two
additional statements. An unavailable report must leave core usage accessible.
Check coverage and D1 costs before expansion. The product analytics database and
public receipts remain independent.

### Optional product analytics

The gateway starts with `PRODUCT_ANALYTICS=0`. Keep it independent of
`INFERENCE_METRICS`, console usage, credit reconciliation and paid inference.
The console can read or change a preference at
`GET|POST /api/console/analytics/consent` and submit a validated intent batch at
`POST /api/console/analytics/events`. These routes use the same site and console
headers. Authenticated changes require the current workspace and browser
session. A tab that opts in before sign-in receives an opaque `revision` for the
displayed choice. To withdraw from that tab, send `enabled: false` with the same
revision. It cannot replace the HTTP-only cookie. A missing or changed visit
returns HTTP 409 with `consent_changed`. If a login has since linked the visit,
the active session must also match the owner. Reload and verify the right
account after a conflict. The signed-in Privacy page uses the authenticated
workspace and can still withdraw without a visit cookie. A message from another
tab stops local collection and invalidates the displayed setting until a reload.
Signing out clears the analytics cookies even while collection is paused.
Neither route accepts a developer API key or a caller-supplied owner.

A browser with an active choice receives a visit revision. Each batch at
`POST /api/console/analytics/events` must echo it in
`X-Gyblos-Consent-Revision`. The gateway requires both the active visit and the
matching revision. A missing or stale revision on an active visit returns
HTTP 409. The console drops queued interactions and retires the active client
timer when the revision changes. The receiver gets neither the revision nor the
browser cookie.

An anonymous opt-in sends `{"enabled":true}`. Only a sign-in form showing an
active choice sends its revision in `X-Gyblos-Consent-Revision` to
`POST /api/console/github` or `POST /api/console/device`. The gateway records an
optional attempt for the matching live visit. Completion can enroll an account
only while the original visit and uncompleted attempt still match. A missing,
expired or replaced choice leaves sign-in available without new enrollment. An
existing account preference still covers subsequent sessions. A successful start
without a displayed opt-in expires that method's flow cookie even when the
request arrived without one. A delayed response from an older console or gateway
cannot complete a different attempt.

The signed-in checkbox sends `{"enabled":true,"account":true}`. When an account
already participates and the current browser does not, the preference response
supplies an opaque revision of that membership. **Also share clicks on this
browser** sends `{"enabled":true,"revision":"<displayed revision>"}`. This
operation can only add a browser to that same membership. An ambiguous signed-in
opt-in or a stale membership returns HTTP 409. Account withdrawal sends
`{"enabled":false}` with the current workspace.

Account withdrawal and deletion of linked choices commit together. The gateway
retains the account reference and withdrawal time for the 30-day visit lifetime.
During sign-in it discards an earlier or simultaneous anonymous choice before
any membership or delivery can be created. The same cutoff rejects account
opt-ins already in flight, even if validation finishes later. A fresh opt-in can
start a new membership. The same scheduled cleanup expires the cutoff and old
anonymous visits. Keep the erasure binding and cleanup schedule available during
pauses.

The Playground reader and the performance observer recognize plain strings and
lists of text and thinking blocks in OpenAI-compatible answers. Display and time
only the answer text in the browser. The Worker tracks the first reasoning
observation separately and never stores the contents in timing records.

With workspace consent, Playground can also submit `playground_response` through
this route. It contains the streaming flag, outcome, first accepted text time
and total duration in milliseconds. The private dashboard shows a separate
client distribution for completed streams from at least ten linked accounts. The
streaming delivery rate separately requires ten accounts with streams. A
cancelled stream can end before the provider sends response headers. Only server
records determine successful API activity and billing. Deploy the receiver and
report readers before updating the console.

When generating a fresh local configuration, set the optional `analyticsService`
in `gateway.private.json` to the name of your private analytics Worker. The
generator preserves independent login and event rate limits, adds two named
bindings and leaves all collection flags off. Omit the field to run the gateway
independently. For an existing private configuration, add the same bindings
explicitly and preserve its other settings. Use `ANALYTICS_EVENTS` for the
`BrowserEvents` entry point and `ANALYTICS_FACTS` for `ServerFacts`. The
generated migrations, a nonempty `ANALYTICS_ACCOUNTS` JSON array of eligible
invitation ID strings, an analytics rate limiter and explicit opt-in are
required. Never put real IDs in a repository config. Exclude staff, testers and
probes. Preserve the bindings and schedule during shutdown to finish erasures.
See the [measurement plan](gateway-analytics-plan.md#consent-and-delivery) for
configuration order, retries and limitations.

The optional
[landing integration](gateway-analytics-plan.md#landing-attribution-across-repositories)
uses a one-use fragment that expires in five minutes. The console removes it
immediately. With consent on both sites it can attribute an arrival to a coarse
campaign and referrer. Its independent switches are off by default.

### Private reporting options

Apply migrations through
[0012](../apps/gateway/migrations/0012_product_withdrawals.sql) to a local
gateway database before running the private pilot rehearsal. See the
[analytics runbook](gateway-analytics-plan.md#private-pilot-measurements) for
sample requirements, units, retention, validation and rollout order. An operator
read uses the named `GatewayReports` service binding, never a public API route.

- `REPORTS_ENABLED=1` permits aggregate reads. Grant this read binding only to
  the private operator Worker. Keep environments separate.
- For optional faster catch-up configure `analyticsQueue` in the local generator
  together with `analyticsService`. Provision a separate private queue per
  environment only after deployment approval. Keep one consumer, one message per
  batch and three retries. A wakeup carries no user data. Without the queue the
  same outbox drains on cron. Keep the maintenance schedule enabled to process
  withdrawals.
- Apply Free Credits migrations through the
  [snapshot](../apps/free-credits/migrations/0005_operator_snapshot.sql) before
  serving the reports. Balance totals may lag the source by five minutes. Each
  source reports its calculation time.
- `ANALYTICS_MODELS` is a JSON array of up to 128 approved public names
  including their provider prefix, such as
  `["managed/example","openai/example"]`. Include a desired but unavailable
  managed alias to count its unmet demand. Never add user-supplied text
  dynamically. Enable `INFERENCE_METRICS` for first-output and authenticated
  refusal evidence.
- `ANALYTICS_SUPPLY` is a private JSON array with one row per seller. Each row
  has the configured `seller` identifier and operator labels `label`, `provider`
  and `buyer`, for example `seller-01`, `provider-02` and `buyer-03`. Use two to
  four digits. Keep assignments stable for the reporting period. Omit ambiguous
  mappings. Capacity comes from the managed route. Never copy a bridge secret
  into the report configuration.
- `CHANNEL_SNAPSHOT` accepts an optional complete USDC statement in the
  [documented format](gateway-analytics-plan.md#private-pilot-measurements). No
  statement means unknown capital. The reporter never opens a wallet.
- For an optional welcome comparison, a fresh local generator accepts
  `grantService` alongside `analyticsService`. It binds `GRANT_ATTRIBUTION` to
  the named `GrantAttribution` entry point of the Free Credits Worker. Leave
  both `GRANT_ATTRIBUTION_FROM` on Gateway and `GRANT_ATTRIBUTION_ENABLED` on
  Free Credits unset. The binding alone grants no results. A future approved
  rollout requires an informed opt-in date in Unix milliseconds on Gateway, the
  value `1` on Free Credits and reporting on both sources. The date must be no
  earlier than the disclosure. Revoke the binding and unset the switches to end
  matching.

The optional settings are independent of payment admission, card processing and
settlement. Leave payment switches off in the rehearsal. The dashboard pilot
environment keeps access disabled. Changing a remote setting or adding a route
needs separate approval.

## Operator reporting

Apply the generated gateway migration before upgrading the scheduled Worker.
These aggregates are private to the operator. They add no public route.

- Query `gateway_key_totals` for issued keys, distinct owners, revoked keys and
  enabled non-revoked keys among retained records. Only keys with committed
  policy rows qualify. A rejected creation or an orphan left during cleanup does
  not count. Revoked keys age out. This snapshot cannot establish lifetime
  creation counts.
- The console groups by day, model and key. Timing averages use available
  measurements from successful requests only. A stream can be interrupted after
  HTTP 200. Its individual timing and terminal outcome remain in Activity. The
  first delta can contain reasoning or tool calls. Token totals and billing
  follow their own evidence.
- Hourly cleanup writes `gateway_cohorts` and deletes expired request rows in
  one transaction. It groups external API attempts by account creation day and
  request start day, each UTC midnight in milliseconds. This operational archive
  is separate from opt-in retention, which uses terminal completion day. The
  archive counts distinct accounts with success and successful calls, excluding
  Playground. A group containing only failed attempts has zero successes. Read
  days 0 through 29 from requests and days 30 through 89 from the archive,
  relative to the last successful cleanup. Never sum daily distinct accounts as
  monthly users. Previously deleted requests cannot be backfilled. Absence of a
  row alone cannot distinguish inactivity from missing history.
- A failed archive rolls back pruning. Investigate a failed schedule promptly to
  avoid retention overruns. The hourly order check runs independently. Keep
  these counts private, especially for small signup groups.

## Managed inference

The default installation needs no payment keys or balances. The managed option
lets several invited accounts use the same operator buyer and seller channel.
Each account retains its own USD balance, API keys and request history. A top-up
pays for inference credits. The operator separately funds its own wallet and
chooses the amount to commit to each seller. A customer top-up neither opens nor
replenishes a channel. Credits cannot be transferred or withdrawn.

Keep this option disabled until the operator has approved the payment methods,
customer terms, seller terms, liquidity, spending limits and recovery plan. Use
synthetic tests for installation checks. A real top-up sends funds and a real
managed request can spend funds. Never fund or open a channel as a test.

### Configure a shared buyer

[ADR 0099](adr/0099-managed-gateway-credit-and-shared-channels.md) describes the
funding, trust and isolation model.

The native connector uses sequential [payment sessions](payment-sessions.md). A
seller can use Ollama, vLLM or another [supported engine](running-a-node.md).
The gateway speaks to a Gyblos buyer. A bare OpenAI-compatible inference URL
does not implement seller approvals or settlement. For concurrent HTTPS
inference, follow the [merchant setup](managed-merchant.md) with a shared offer
and a process on each side. A batch shares one approval, so a slow or uncertain
request can delay the entire batch.

1. On an isolated operator host, prepare a dedicated
   [buyer profile](buyer-init.md) for mainnet USDC with a configured seller,
   confirmed prices, a nonzero limit per answer and explicit channel and renewal
   limits. After approval, start `gyblos buyer start --seller <nodeId>`. Leave
   `allow_pinned_fallback = false`. Keep the paid buyer's private home, wallet,
   operator token and journals inaccessible to invited accounts and the Worker.
2. With the buyer running, create a dedicated [delegated key](buyer-api-keys.md)
   using `gyblos buyer keys create <name> --limit <usdc>`. Choose a positive
   lifetime cap. Store the key immediately in the connector's secret manager.
   The cap applies to traffic from every account using that key.
3. Set the Worker secret `MANAGED_BUYERS` to a JSON array of up to 64 sellers.
   Each entry needs a distinct `seller` (64 lowercase hexadecimal characters),
   `secret` (a unique random bridge credential, e.g. 32 random bytes encoded as
   hex) and a `models` list of 1 to 128 entries. The default `transport` is
   `native` and its `capacity` must be one. Use `https` only with a compatible
   merchant connector, exactly one model per channel generation and a negotiated
   `capacity` of 1 to 200. This number caps admission. It does not guarantee
   throughput. An illustrative model entry follows.

   ```json
   {
     "alias": "small-chat",
     "model": "qwen3-0.6b",
     "inputAtomicPerMtok": "60000",
     "outputAtomicPerMtok": "600000",
     "maxInputTokens": 4096,
     "maxOutputTokens": 1024
   }
   ```

   Use the seller's actual model ID, **net** prices in whole micro-USDC per
   million tokens and supported limits. The public ID for this example is
   `managed/small-chat`. To pool sellers behind an alias, give them identical
   model IDs, net rates and token limits. Set a positive price on at least one
   side. Respect the seller's context bound, the gateway's 4,096-token output
   limit and the buyer's per-request cost limit. Recheck these values whenever
   an offer changes.

4. Launch a separate connector with `pnpm --filter @gyblos/gateway host` from
   the repository root, in the same loopback network namespace as the paid
   buyer. A container with its own network namespace cannot reach a buyer on the
   host's loopback address. Keep the buyer private. Inject these values through
   the service manager and omit `GATEWAY_FREE_NODES` and `GATEWAY_WELCOME`.

   | Connector setting            | Value                                                                   |
   | ---------------------------- | ----------------------------------------------------------------------- |
   | `GATEWAY_ACCOUNT`            | `managed-` followed by the seller's full node ID                        |
   | `GATEWAY_ORIGIN`             | The console's HTTPS origin                                              |
   | `GATEWAY_TOKEN`              | The matching managed bridge secret, distinct from each invitation       |
   | `GATEWAY_MANAGED_BUYER_PORT` | Local buyer port on `127.0.0.1`                                         |
   | `GATEWAY_MANAGED_BUYER_KEY`  | Capped delegated key from step 2                                        |
   | `GATEWAY_MANAGED_MODELS`     | JSON array of canonical model IDs, without aliases or provider prefixes |

The connector checks the
[local buyer API](../apps/docs/content/docs/reference/local-buyer-api.mdx#managed)
before forwarding a prompt. A bodyless `GET /v1/gyblos/managed-chat` includes
the seller, model, request ID, exact gross rates and per-request maximum. The
`POST` uses the returned `ETag` as `If-Match`. A successful preflight reserves
no seller slot and spends no funds. Keep this route on loopback. Clients of the
public chat API must use their own gateway keys. Keep the connector's delegated
key on the buyer host.

### Enable credits and accept native USDC

Apply the generated migrations before enabling this feature. The initial
settings generator leaves credits off. With approval, configure these Worker
bindings separately from the connector.

| Binding           | Role                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------ |
| `CREDITS_ENABLED` | Only the string `1` enables credits and spending. The installer sets `0`.                        |
| `USDC_RECIPIENT`  | Public Solana wallet address for payments, never a private key or token account address          |
| `SOLANA_RPC_URL`  | Operator-controlled HTTPS endpoint for independent mainnet reads. Keep any access token private. |

For a free pilot, leave both `CREDITS_ENABLED` and `STRIPE_ENABLED` at `0`. Keep
payment credentials, managed offers and receiving addresses unconfigured. The
console can still list the dedicated buyer's free offers. A browser session and
the current workspace are required for the following credit calls.

- `GET /api/console/credits` returns the owner's available and held micro-USD,
  supported methods, review state, recent orders and ledger entries.
- `POST /api/console/topups` creates an order for a client-generated UUID v4,
  method, integer number of USD cents and explicit confirmation. For USDC, the
  response contains a Solana Pay link with a unique reference. One USDC buys one
  USD in credits after finalization.
- `POST /api/console/topups/check` takes the original order ID. The Worker
  checks the mainnet genesis hash, finalized transaction, reference, token
  transfer, mint, destination and exact balance change. Repeated checks of the
  same payment cannot create a second credit. The scheduled Worker also checks a
  bounded set of pending orders.

If a top-up stays pending, investigate the original order. Keep access to the
receiving account and payment records. Reconcile outstanding orders before
changing the recipient. Never ask a customer to pay again to clear a pending
order. If a payment enters review, investigate the affected account before
authorizing additional spending.

### Optional Stripe Checkout

The installer sets `STRIPE_ENABLED` to `0`. The Worker requires both switches to
equal the string `1` and both Stripe secrets to be present. A missing or
disabled switch prevents new card orders, webhook processing, manual card checks
and scheduled card reconciliation. Credential provisioning alone cannot enable
cards. Disabling only Stripe keeps separately configured USDC available.

After explicit approval for live payments, register a Stripe HTTPS endpoint at
`https://<console-host>/webhooks/stripe`. Subscribe to
`checkout.session.completed`, `checkout.session.async_payment_succeeded`,
`charge.refunded` and `charge.dispute.created`. Provision `STRIPE_SECRET_KEY`
and that endpoint's `STRIPE_WEBHOOK_SECRET` as private Worker secrets. Keep them
out of the installer plan, buyer hosts and frontend. The Worker accepts only
live, paid, complete card sessions with the expected order, amount and currency.
Returning to the console never credits an order by itself.

If you pause card processing with outstanding orders, review open Checkout
sessions in Stripe. A switch change does not expire an external Checkout link.
Reconcile missed events, including refunds and disputes, when resuming. Exercise
these paths offline with `tests/gateway-credits.test.ts`.

### Charge a request and reconcile the seller

Set `managed: true` at key creation to allow spending. Existing keys keep their
original permissions. The Playground requests a separate confirmation with a
ceiling in `x-gyblos-max-charge-micros`. API clients may supply the same
ceiling, a session hint and an idempotency key. See the
[client guide](../apps/docs/content/docs/buyers/gateway.mdx#spending). The
native free route, welcome credit and BYOK remain independent. One operator
buyer serves different accounts through the same reusable x402 channel. Native
calls run sequentially. The HTTPS connector can execute multiple calls in one
batch.

The gateway reserves the request slot, selects the first eligible seller and
records the credit hold in one D1 transaction. After admission a valid retry
with the same account, API key and `Idempotency-Key` returns `409` and the
original `x-request-id` even at the daily or parallel limit. It consumes no
additional quota or credit and creates no second activity row.

The gateway computes a hold from `maxInputTokens` and the caller's output limit.
If the caller omits both `max_tokens` and `max_completion_tokens`, a managed
request defaults to the smaller of 512 or `maxOutputTokens`. The buyer
separately checks the seller's maximum against the channel. The operator's
credit ledger uses integer micro-USD. The channel uses integer micro-USDC. These
amounts differ even when the same token counts determine both.

- For the customer, divide the weighted net cost by `0.945` for the initial 5.5%
  gateway share. Round the charge up once to whole micro-USD. A verified
  zero-output approval costs zero.
- For the operator's channel, use the [protocol fee](payments.md#protocol-fee)
  of 4% on the seller's net rates. Never apply that fee again to the customer.
- At the example rates above, 25 input tokens and 128 output tokens cost the
  customer 83 micro-USD. The buyer approves 82 micro-USDC on the channel. The
  seller receives its share when the channel settles. The channel returns its
  unused deposit to the operator.

The gateway charges actual usage and releases the rest of the hold after a
verified approval. The approval records the cumulative amount the seller can
claim. Only final settlement proves the on-chain transfer. If a request is
proved unsent, release its hold without charging. When the outcome is unknown,
retain the reservation, identify the affected request by ID and follow
[payment recovery](recovery.md). Avoid automatic replay and preserve the
seller's journals and committed funds. Reconciliation of one seller must leave
unrelated sellers available.

Keep the Worker cron trigger `*/2 * * * *` alongside the hourly cleanup. Every
two minutes it checks up to 12 pending HTTPS receipts, without resending
inference requests. A missing receipt leaves the hold in place.

A pending native reservation stores the gateway request ID privately as
`managedRequestId`. The ID disappears from the buyer reservation when the
operation completes. The public key summary does not expose it. Retain the D1
record even after completion. If a connector loses the response, the absence of
a native reservation cannot establish whether a charge occurred. Investigate
before releasing a hold or sending another request.

## Maintenance and recovery

For managed accounts, reconcile pending top-ups, outstanding holds and seller
approvals before retiring any account, connector or channel. Disable new
spending by revoking the affected keys, retain the same database and keep the
buyer state available for recovery. A balance shown in the dashboard is separate
from the amount committed to a seller. Neither can be reconstructed from the
30-day activity view.

Keep the project name, account IDs and Worker secrets on upgrade. Preserve any
buyer volumes and bridge credentials. Review changes to `wrangler.jsonc` against
your private config, apply any new migrations to the correct D1 database, deploy
the Worker and rebuild any connectors from the same revision. Keep the prior
image until health, sign-in and the model catalog are verified. Generate schema
changes only with `pnpm gateway:db:generate` from the root and review the
generated history before applying it. Never edit an applied migration.

For an existing private Worker, keep `nodejs_compat` and include
`fetch_redirect_error` in `compatibility_flags`. With the pinned compatibility
date, Workers otherwise rejects the GitHub web login, Stripe and Solana RPC
requests before sending them. The flag lets these requests reject redirects
without following them. It leaves billing and Stripe activation unchanged.

If the dedicated buyer is unavailable, check the container state, the configured
origin and the phase of any sanitized diagnostic. Reconnect with the same
volume. A failed native request does not reroute to a paid service.
External-enabled keys can continue to work during a buyer outage. If the buyer
session has expired, the owner can sign in again. Signing out of the console
does not revoke application keys or delete the node's renewable login.

To remove access, remove the numeric ID from the Worker invitation list and stop
that user's dedicated connector if present. Revoke API keys and upstream
credentials before retiring an account. Protect old volumes and backups. Loss of
the volume may prevent recovery of a node-bound welcome credit. Rotate a bridge
secret in the Worker and its one connector together, then restart the connector.
Rotating the session secret requires fresh logins. To rotate the provider
encryption key, remove active connections first, rotate the key and have each
owner reconnect. Revoke compromised provider keys at their issuer.
