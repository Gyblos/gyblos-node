# Run a Gyblos gateway

One Cloudflare Worker serves the console, an OpenAI-compatible Chat Completions
API and Better Auth sessions. The smallest installation uses GitHub web sign-in
and the customer's own provider key (BYOK). It needs no buyer process. Managed
models add a shared operator buyer. Both [invited users](#private-shared-buyers)
and [public signups](#open-registration) can share wallet-free buyers for
zero-price offers. An approved operator can also enable
[shared welcome credit](#shared-welcome-credit). See
[ADR 0098](adr/0098-hosted-gateway.md) for the original dedicated setup and the
[app layout](../apps/gateway/README.md).

New installations default to invitation only. The
[hosted console](https://app.gyblos.tech) accepts GitHub signups for free
offers. The welcome campaign has a separate
[access list](free-credits.md#pilot-access). The operator handles requests in
transit and can decrypt connected provider credentials. Review the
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
| `managedOnly: true` | GitHub web OAuth   | BYOK, shared free and welcome offers or configured `managed/` models    | No per-user buyer or bridge secret              |
| Default             | GitHub device code | BYOK, managed models, dedicated free offers and eligible welcome credit | Dedicated buyer and bridge secret per GitHub ID |

A web invitation leaves credit spending off. The operator must separately enable
[managed inference](#managed-inference) and the customer must authorize
spending. All account types use the same API key permissions. Adding managed
capacity does not add free models to web invitations.

The invitation list is a Worker secret. The installer checks the serialized
`ACCOUNTS` value against an 8,192-byte limit. Public accounts live in D1 and do
not add Worker bindings, buyer processes, volumes or secrets.

### Private shared buyers

To offer a wallet-free pool to invited GitHub web accounts, set `sharedAccess`
to `"invited"` in the private installer plan. Include at least one web
invitation, one operator slot and the signed seller pins described
[below](#open-registration). Use verified numeric IDs for the account and the
operator. Add the following fields to the first-install plan. Also replace the
example’s empty `sellers` array with at least one
[signed free offer](#open-registration). Keeping it empty requires a separately
configured [campaign-only pool](#shared-welcome-credit).

```json
{
  "accounts": [{ "id": "123", "login": "octocat", "managedOnly": true }],
  "sharedBuyers": [{ "id": "free-a", "operatorId": "456" }],
  "sharedAccess": "invited",
  "welcome": false
}
```

**Omitting `sharedAccess` when specifying `sharedBuyers` enables public
registration.** On an existing Worker, keep the account list, secrets and
database. Set `OPEN_SIGNUP=invited` explicitly. This requires the same pool,
operator login and GitHub OAuth bindings as open registration. The web
invitation keeps its workspace and keys. The Worker checks membership on every
authenticated request. Removing an invitation in this mode blocks its sessions
and keys. Existing public workspaces also lose access. Set `OPEN_SIGNUP=0` to
disable shared access entirely. To stop new signups without closing existing
public accounts, use [`existing`](#close-signup) instead.

A device invitation keeps its dedicated buyer, even with this setting. If there
is no web OAuth app, retain the device flow. Never repurpose a personal buyer
volume as a pool slot. Starting and cancelling a device login checks the bridge.
Confirming it in GitHub and completing a keyed request checks the invited user's
path.

#### Move a private console and its buyers

1. Verify HTTPS on the new console host and keep the existing API host. Set
   `ORIGIN` to the new origin and keep `API_ORIGIN` unchanged. If the previous
   console has its own host, retain that route and set `PREVIOUS_CONSOLE_ORIGIN`
   to its exact HTTPS origin. Only plain GET or HEAD requests for its root,
   without a query, `Authorization`, `x-api-key` or upgrade, receive a temporary
   redirect. Start a new sign-in at the new host. Callbacks, API requests and
   buyer connections cannot follow this redirect.
2. Keep the same D1 database, `AUTH_SECRET` and `BYOK_MASTER`. Use a separate
   version for a domain-only move if web credentials are pending. Keep device
   invitations and `OPEN_SIGNUP=0` in that version. Drain each dedicated
   connector before restarting it with the new `GATEWAY_ORIGIN`. Keep its
   original volume and never run two writers against it.
3. Configure [web sign-in](#github-web-sign-in) for the new origin. In a staged
   version, replace each moving device invitation with a web invitation using
   the **same numeric ID** and `managedOnly: true`. Preserve all other
   invitations. Keep registration private with `OPEN_SIGNUP=invited`. Set
   `CREDITS_ENABLED=0` and `STRIPE_ENABLED=0`. Supply only the required Worker
   secrets. Never ship the OAuth credentials to a buyer host.
4. Give each shared buyer its own secret, new volume and operator login. Use the
   new console origin. Confirm the operator on each device flow before starting
   that buyer. Verify both connections separately. Two buyers can send two
   requests, but the seller, model and engine must each allow that many
   concurrent generations. A signed capacity of one still limits the offer to
   one.
5. Drain and stop only the dedicated connectors whose invitations move to web
   access. Preserve their credentials and volumes for rollback. Leave dedicated
   connectors for any remaining device invitations running.
6. Check the existing account's history, quotas and key permissions after web
   sign-in. Match
   [local and deployed checks](gateway-free-acceptance.md#private-pilot) to the
   correct environment. On failure restore the previous Worker version and its
   matching connector origins and stop the replacement connectors. Preserve the
   database, buyer volumes and revocations across rollback.

### Open registration

Use a GitHub OAuth App and a pool of one to eight operator buyers. A first
installation can use the following fields in the private plan in step 3. Supply
your own operator's numeric ID. For this free example, supply a nonempty
`sellers` list. For a [campaign-only plan](#shared-welcome-credit), use an empty
list and configure promotions on every slot. Use a separate slot ID, empty
private home and bridge token for every buyer. The same operator may authorize
multiple slots.

```json
{
  "accounts": [],
  "sharedBuyers": [{ "id": "free-a", "operatorId": "123" }],
  "welcome": false
}
```

Pin up to 32 distinct free model IDs. For free requests, a slot accepts only
signed offers from the configured seller with the exact model, variant and
quantization and zero input and output prices. Verify the seller has published a
[free offer](../apps/docs/content/docs/sellers/models-offers.mdx) and can accept
the test prompt plus the requested maximum output under both token caps. A model
eligible for welcome credit can still be priced. Never use a campaign, another
user's buyer or a provider key as a fallback. Serving an offer can cost the
operator money even if the buyer pays zero.

The installer sets `OPEN_SIGNUP=1` for this plan. It sets `CREDITS_ENABLED`,
`TOPUPS_ENABLED` and `STRIPE_ENABLED` to `0`, so the installation starts free.
To add paid models later, see
[free and paid models together](#free-and-paid-together). The Worker secret
`SHARED_BUYERS` contains a serialized array of objects with `id`, a unique
generated `secret` and `models` (bare model IDs). The native connector gets the
corresponding `GATEWAY_ACCOUNT`, `GATEWAY_TOKEN`, `GATEWAY_OPERATOR_ID`,
`GATEWAY_ORIGIN`, `GATEWAY_FREE_NODES` and `GATEWAY_WELCOME=0`. Slot IDs use
`free-` and 1–24 lowercase letters or digits. Never reuse a bridge secret. Open
access requires a valid pool and both GitHub bindings. The billing switches do
not change who can sign in. If the pool becomes unusable, new signups stop and
existing accounts keep their keys, history and other routes.

Existing device invitations still require their device flow. Web invitees retain
their account and gain shared free models when open access is enabled. Public
and invited accounts have separate ownership records. Changing a public user's
ID to an invitation isolates the old keys and history. Removing the invitation
restores the public workspace while `OPEN_SIGNUP` is `1` or `existing`. An
account with a credit order is the exception. It stays on its public workspace
so an invitation cannot hide its balance. See
[ADR 0113](adr/0113-open-gateway-free-buyers.md) and
[ADR 0117](adr/0117-purchased-credit-keeps-its-account.md).

#### Close signup

| `OPEN_SIGNUP` | New public accounts | Existing public accounts        |
| ------------- | ------------------- | ------------------------------- |
| `1`           | Accepted            | Keep access                     |
| `existing`    | Refused             | Keep access and can sign in     |
| `invited`     | Refused             | Lose access until it reopens    |
| `0`           | Refused             | Lose access, keys and API calls |

Use `existing` to stop growth. Both `invited` and `0` also block customers who
hold purchased credit, so keep `0` for an emergency stop. No value erases data
or permanently revokes keys.

### Free and paid together

Public accounts can use free models and buy credit for
[managed models](#enable-credits-and-accept-native-usdc) in the same console.

**If `OPEN_SIGNUP` is `1` or `existing` and billing is on, upgrading opens
public access.** Earlier versions kept it closed. Set `OPEN_SIGNUP=0` before you
upgrade to keep it closed. With `invited`, accounts invited for web access gain
the free models and any welcome credit of the pool.

Settle an invited customer's balance before you remove the invitation. Removing
it closes that workspace and its credit, even while registration is open. The
customer would enter a new public workspace with no balance.

1. Upgrade both connectors, then the Worker. See
   [ADR 0118](adr/0118-cancelled-paid-answers-finish.md).
2. Configure and test the managed offers with `CREDITS_ENABLED=1` and
   `TOPUPS_ENABLED=0`. Customers see paid models but cannot buy credit yet.
3. Set `TOPUPS_ENABLED=1` with only the USDC settings. Keep `STRIPE_ENABLED=0`
   until you accept the risk of card disputes.

Give each seller and each free buyer its own bridge secret. If a seller shares
one with a free buyer, all paid models stay unavailable.

A free request never uses credit, and a `managed/` request never uses a free
buyer. Setting `TOPUPS_ENABLED=0` stops sales without affecting free models or
existing balances. See
[ADR 0120](adr/0120-free-and-paid-models-share-the-gateway.md).

### Shared welcome credit

This is an optional configuration for an approved campaign. Keep
`welcome: false` in the shared plan, `GATEWAY_WELCOME=0` on these hosts and
`CREDITS_ENABLED=0` and `STRIPE_ENABLED=0` on the gateway. Do not attach a
wallet, channel, managed buyer or the operator's personal welcome grant.
Existing dedicated buyers keep their own claim flow.

**Prepare the deployment.** Complete the
[free checks](gateway-free-acceptance.md) and
[D1 upgrade checks](#d1-upgrade-checks) first. Rehearse with synthetic accounts
and local databases. Follow the
[credits rollout](free-credits.md#reserve-rollout) for the Worker and designated
sellers. Update the discovery and receipt readers, the credits Worker and the
gateway before enabling the new seller features. Enable shared claims only after
checking each participating seller and buyer. A live migration, deployment,
claim or change to a campaign requires separate approval.

The signed quote determines whether `cache_usage_v1` applies. The
[credit service](free-credits.md#budget) must accept both ordinary and
cache-aware reservations and reports before a seller uses that option.

**Configure the issuer.** Use a dedicated Ed25519 key pair for this gateway.
Keep the grant signer and the buyer authentication signer separate. These
settings belong to different processes.

| Owner             | Setting                       | Value                                                                             |
| ----------------- | ----------------------------- | --------------------------------------------------------------------------------- |
| Gateway Worker    | `PROMOTION_CREDITS`           | Service binding to the approved credits Worker in the same environment            |
| Gateway Worker    | `PROMOTION_SIGNING_KEY`       | Secret containing the gateway issuer's base64 PKCS#8 private key                  |
| Credits Worker    | `CREDIT_GATEWAY_PUBLIC_KEY`   | Matching base58 public key, distinct from the grant and buyer auth keys           |
| Credits Worker    | `CREDIT_GATEWAY_BUYERS`       | Comma-separated list of unique authorized operator buyer node addresses in base58 |
| Shared buyer host | `GATEWAY_SHARED_PROMOTIONS=1` | Allow campaign requests on this connector, after the Worker rollout               |

Configure the two credits Worker settings together. The original
[campaign access rules](free-credits.md#pilot-access), account age, claim cap,
expiry and seller-model list all still apply. Never expose signing keys or
signed grants to the browser. A gateway key authorizes claims for only the
listed nodes.

**Map slots to buyers.** For a first installation, authenticate the operator on
each persistent buyer volume and verify its public node ID. Keep the `id` and
unique `secret` for each slot in the serialized `SHARED_BUYERS` Worker secret.
Add the following fields together on participating slots and set the
corresponding host switch. If the operator already knows the buyer identities
when generating a plan, `sharedBuyers[]` accepts the same pair and the installer
generates those settings for the selected slots. A campaign-only plan sets
`sellers: []` and requires both fields on **every** shared slot. A plan with
free sellers can enable a campaign on a subset of slots. Provision the service
binding and issuer secret separately. The installer never generates a campaign
signer, claims credits or enables customer payments.

- `buyerNode` must be the operator buyer's public node identity in 64 lowercase
  hexadecimal characters. Use the same public key in base58 in
  `CREDIT_GATEWAY_BUYERS`. The seller's node ID and the operator's numeric
  GitHub ID are different identifiers. The host's model lookup must confirm the
  configured buyer identity before a claim.
- `promotions` is a nonempty list of distinct bare model IDs from
  `WELCOME_NODES`. Keep campaign IDs out of every slot's zero-price `models`
  list. A slot with promotions can use `models: []`. If no slot has free models,
  both the issuer key and service binding are required for open registration. A
  free-only slot still needs a nonempty list. Never put a priced offer in
  `GATEWAY_FREE_NODES`.

Always preserve the slot's buyer home and node key across restarts. During an
outage, restore that same volume before attempting to use existing grants.

**Verify account isolation.** With promotions enabled the gateway stores the
verified GitHub account creation time in milliseconds for age checks.
`GET /api/console/trial` checks eligibility and status. Only the user's explicit
confirmation sends `POST /api/console/trial` to claim. Shared users send
`{"confirm":true,"models":[...]}` with the ordered list from the preview. If the
list changed, refresh and review it again before claiming. The first claim pins
the account to a shared buyer node. The grant follows the GitHub account across
web invitation changes, API keys and Playground. Other users on the same node
have separate balances. A claim elsewhere cannot be moved to this gateway. Check
that signing in and refreshing the catalog never claim a place.

For a restricted trial, collect only the public GitHub usernames of consenting
participants. Check account age, prior claims and remaining places before
changing the credit service's private list. Preserve existing authorizations.
Keep participants out of `ACCOUNTS` to exercise the public path. A participant
who signed in before the issuer was configured can sign in again to record the
verified account creation time. Each participant reviews and confirms the offer
in their own session. Never collect their API keys, OAuth codes or cookies. Use
the [installation checklist](gateway-free-acceptance.md#checks-before-promotion)
to verify free traffic, balance changes and revocation separately.

For a `welcome` model, confirm the assigned buyer and a signed, eligible offer.
The credits Worker reserves the buyer's signed maximum against the customer's
grant. The seller separately reserves the maximum cost of the current request in
its [private daily budget](free-credits.md#seller-execution). A report settles
actual use and releases the unused portion. An exhausted account gets HTTP 402
`insufficient_credits` on a campaign request. Check a second user's balance
after a successful request and a refusal. A missing assigned buyer must leave
free requests available on other eligible slots. Never replay a submitted
prompt, spend the operator's grant or switch to another funding source.

### GitHub web sign-in

For any web sign-in, use a dedicated GitHub OAuth App for the console. Set its
callback to `https://<console-host>/api/auth/github/callback` on the console
origin, even when the API uses a different host. Supply `GITHUB_CLIENT_ID` and
`GITHUB_CLIENT_SECRET` separately as Worker secrets. The installer does not
create these credentials. Keep them off the buyer host, out of browser assets
and out of the installation plan.

The console reads the available methods from `GET /api/console/device`. Web
sign-in requires both OAuth bindings and either open access or a web invitation.
To start it, the console sends an empty JSON object (`{}`) to
`POST /api/console/github` and navigates to the returned authorization URL.
Better Auth handles OAuth state and PKCE. Keep these calls on the console
origin. GitHub returns a single `code` and `state`. If the response includes
`iss`, it must appear once and match the full issuer in
[GitHub's OAuth metadata](https://github.com/.well-known/oauth-authorization-server/login/oauth)
exactly, including the path in `https://github.com/login/oauth`. The Gateway
rejects duplicate or unexpected parameters before exchanging the code. Register
the callback without a query string.

The callback checks the numeric ID from GitHub's `/user` response against the
configured access mode. A matching handle alone cannot grant access. The Worker
requests no email or private repository access, rejects tokens with additional
scopes and discards the token after checking identity. Device invitations
continue to use their node-bound sign-in and cannot sign in through this
callback.

## First installation

Use the repository's Node and pnpm versions, a Cloudflare account with D1,
Workers, SQLite-backed Durable Objects, rate limiting and a zone for custom
domains. Agree on who can administer the database and Worker. All remote actions
in a Gyblos environment require the founder's approval. Independently hosted
deployments need their own account owner's approval.

For device invitations or shared buyers, add a Linux Docker host with Compose v2
and persistent storage. Permit outbound HTTPS and WSS. Enable outbound Iroh
traffic when using Iroh sellers. The connector publishes no port. A Durable
Object manages each buyer's outbound connection. A web-only BYOK installation
skips this host.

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

   | Field                            | Meaning                                                                                                                                                                                   |
   | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `name`, `databaseId`             | The new Worker and D1 name and the UUID from the create command                                                                                                                           |
   | `consoleHost`, `apiHost`         | Bare HTTPS hostnames in your zone, without a path or scheme. They may match.                                                                                                              |
   | `accounts`                       | Unique GitHub handles and verified numeric IDs as decimal strings. Set `managedOnly: true` for web invitations. Use `[]` for open signup alone.                                           |
   | `sharedAccess`                   | Set to `"invited"` for [private shared buyers](#private-shared-buyers). Omission with a pool enables public registration.                                                                 |
   | `sharedBuyers`                   | Slots for private or [open registration](#open-registration). Give each a unique ID and an operator ID. Without free sellers, set [campaign fields](#shared-welcome-credit) on each slot. |
   | `sellers`                        | Exact free offers you control or trust. Use one model ID per entry. Leave empty for connected providers only or a campaign-only pool.                                                     |
   | `welcome`                        | Leave false unless you are operating a deployment approved for the existing Gyblos campaign.                                                                                              |
   | `analyticsService`               | Optional private Worker name for [consented analytics](#optional-product-analytics). Omit for a standalone Gateway.                                                                       |
   | `analyticsQueue`, `grantService` | Optional queue and Free Credits Worker names for [private reporting](#private-reporting-options). Each requires `analyticsService`.                                                       |

   For web invitations without shared buyers, you can omit `sellers` and
   `welcome`. For example, the following `accounts` array generates the same
   JSON array in the `ACCOUNTS` Worker secret, without a `secret` field. Replace
   the sample identity with the verified public ID and login of your invitee.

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
   `secrets.json`. Device invitations and shared slots generate a bridge secret
   and a `buyer-<id>.env` file. Their services appear in `compose.json`. A
   provider-only installation generates no Compose file or buyer environments.
   The command refuses to overwrite existing settings. Back up the generated
   files encrypted and restrict the private directory to the operator.
   Wrangler's cache is disposable only after these files are secured. Keep all
   these files out of version control, build contexts, logs and chat. Review the
   routes, D1 name and database ID before deployment.

5. Follow the [D1 upgrade checks](#d1-upgrade-checks) for a verified empty
   database. After approval, apply the reviewed Gateway migrations to that
   database and verify the result before deploying the Worker from
   `apps/gateway`. Use the private configuration and secret provisioning process
   for the same environment. For web sign-in, include the
   [two additional OAuth secrets](#github-web-sign-in) before inviting users.

   `AUTH_SECRET` signs Better Auth cookies. `BYOK_MASTER` is an independent
   base64-encoded 32-byte AES key. `ACCOUNTS` is a JSON string with one login,
   numeric ID and either `managedOnly: true` or a random bridge credential
   (`secret`) per invitation. The Worker keeps those values out of public
   assets. Better Auth's generic management endpoints are not mounted.

6. Skip this step if there are no buyer services. Otherwise, build the dedicated
   image on the buyer host from the repository root. Only transfer the Compose
   file and the required per-buyer environment files to a private directory on
   the host via your secure provisioning process. Keep `secrets.json` and
   Cloudflare credentials off the host. Run Compose in that private directory.
   For each shared slot, run the login command in a terminal before starting
   services. Approve only the displayed device code with the configured operator
   account. Skip login for dedicated services.

   ```sh
   docker build -f apps/gateway/Dockerfile -t gyblos-gateway-host:local .
   docker compose -f compose.json config --quiet
   docker compose -f compose.json run --rm --no-deps buyer-free-a login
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

Run the [software checks](gateway-code-acceptance.md) with isolated identities,
local engines and disposable test tokens. The matching
[release checklist](gateway-free-acceptance.md) identifies the checks that
require deployment or provider evidence. Confirm the available models and user
journey for each enabled funding mode before announcing signup.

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
- Check the public guides before sharing their links. Build the static site with
  `pnpm docs:build` and run `pnpm docs:test`. Open the guides in
  [English](https://docs.gyblos.com/en/buyers/gateway) and
  [Spanish](https://docs.gyblos.com/es/buyers/gateway) in a fresh browser.
  Require HTTP 200, the matching language and a link to the intended console. A
  successful local export cannot establish which version is deployed.
- Listing models is free and does not use a chat request. `GET /v1/models`
  requires a Gyblos API key to select the account and its allowed models. Verify
  that a request without a key returns HTTP 401.
- For private web access, use **Continue with GitHub** with an invited account.
  Verify the callback returns to the console and **Gateway online** appears.
  Create a key with both optional permissions off and list models with it.
  Expect HTTP 200, `"buyer": false` and an empty catalog on a fresh BYOK-only
  installation. With a private pool, verify `shared: true`, `connected: true`,
  `loginRequired: false` and the expected funding source. Check a second
  authorized workspace separately. Keep public registration disabled.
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
  `byok`. Web accounts without a buyer receive `"buyer": false`. Shared accounts
  receive `"shared": true`, `"loginRequired": false` and `connected` when at
  least one slot returned a valid catalog. An empty catalog can indicate no
  eligible offers. For dedicated buyers the `loginRequired` flag refers to the
  device sign-in for that buyer. Neither field measures managed or BYOK
  availability. The browser scopes its actions to the workspace ID it loaded and
  discards local workspace state when that identity changes in another tab. The
  small Chat Completions subset accepts text conversations and forwards
  supported tool fields to the chosen model. Streaming uses SSE. The dedicated
  free connector has one execution slot. Each shared free buyer admits one chat
  and one independent catalog query. Overlapping model lists and campaign
  previews on the same buyer share [one read](adr/0115-shared-catalog-reads.md).
  Each account still gets its own eligibility checks. A later refresh queries
  the buyer again. A free chat can try another eligible slot only before sending
  the prompt. Welcome chats stay on their assigned buyer. If all slots are busy,
  expect HTTP 429. A pinned free seller that confirms saturation can also return
  429 even with an idle buyer. An unreachable seller or a pool with no connected
  buyer can return 503. Two admitted chats may be active per account. Each
  request has a 225-second deadline. Input is bounded at 512 KiB and responses
  at 4 MiB. Request at most 4,096 output tokens. The default is 512. Send a
  positive integer for at most one of `max_tokens` and `max_completion_tokens`.
  Explicit `null` values are invalid. Model, seller and credit constraints may
  lower the limit.
- There are 16 active keys per account, 100 daily requests by default per key
  and two separate account allowances of 250 including Playground: one for
  `managed/` models and one shared by free, welcome and external models. A key
  limit counts both kinds together. An atomic D1 reservation checks ownership,
  revocation and limits before dispatch. An admitted failed or cancelled request
  still consumes one slot for the UTC day. Key limits count requests. They do
  not impose a dollar limit on spending or on a provider invoice.
- A gateway error response carries `x-should-retry: false` to discourage
  duplicate submissions. This is a nonstandard SDK hint. It cannot prevent
  retries when a response never arrives. Disable automatic retries in clients
  and check the outcome before resending. HTTP 429 distinguishes `limit_reached`
  for gateway, buyer or free seller admission, `seller_token_limit` for
  confirmed free token limits and `provider_rate_limited` for external limits.
  Only known buyer error codes are translated. Upstream error bodies are never
  copied into a client error.
- The optional [welcome credit](free-credits.md) is an explicit one-time claim
  on an eligible account. A disabled campaign or a credit tied to another buyer
  cannot authorize a request here. The gateway caps a welcome quote at USD 0.10
  and the remaining campaign balance. **Providers → Gyblos → Welcome credit**
  displays the remaining USD balance with up to six decimal places so that usage
  below one cent stays visible. Direct provider requests use `openai/<model>`,
  `openrouter/<model>` or `anthropic/<model>` and the configured model must
  match exactly. One model is configured per provider. A request never falls
  back across providers or funding methods.
- Add `enable_request_signal` to an existing Worker configuration when upgrading
  if it is missing. During a quiet shared free SSE stream, the Worker sends a
  comment on an idle timer tick when the client can receive data. Comments carry
  no generated text, token counts or usage. A half-closed HTTP/1.1 connection
  can still receive data. Detection may wait for the next write, especially
  before response headers. The timer does not limit engine latency.
- When the Worker observes a disconnected stream, it cancels the reader and
  records the delivery outcome even if the client never reads the next chunk. A
  managed charge already being recorded can still complete once. A paid answer
  that reached the buyer finishes there and is charged in full. One cancelled
  earlier is released without charge. The Worker asks for its receipt during the
  next 15 seconds and the sweep continues after that. The seller stays open to
  other customers until the 225-second deadline. Without a verified outcome by
  then the reservation stays in review and blocks the seller. An account can
  have two unresolved paid requests before their deadline. See
  [ADR 0118](adr/0118-cancelled-paid-answers-finish.md). Look up the original
  request before choosing whether to submit a new one.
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

### Shared buyer masking

Upgrade the native buyer and connector together, then the Worker. Reconnect any
existing slots. A new host advertises `x-gyblos-mask-scopes: 1` over the private
bridge. Only a native chat carries the opaque tag and only the local inference
POST uses `gyblos-mask-scope`. Keep both headers and the bridge envelope out of
logs. The Gateway derives the tag from the authenticated account, API key or
Playground identity and the connector. Discard client attempts to select a
scope.

Keep the [refused command history](adr/0101-hide-recognized-keys.md) with the
same masking state. Each scope retains at most 256 refused commands, up to 8,192
bytes each and 262,144 bytes in total. A match requires the tool call ID and the
same conversation through the last user message or tool result before the call.
The comparison ignores system messages and subsequent assistant text in that
turn. A new scope keeps the refusal notice. Verify isolation across accounts,
API keys and Playground, including after eviction, before sharing any native
connector.

The buyer keeps the 128 most recently used scopes in memory. A fresh scope
cannot recognize an unlabelled value solely because it appeared in a previous
reply. With an older Worker, an upgraded host uses fresh state on every chat. An
older host still has its original behavior. Drain it before allowing shared
access. BYOK and managed HTTP merchants bypass this native buyer. Review
[ADR 0114](adr/0114-hosted-buyer-mask-history.md) and run the
[scope checks](../tests/gateway-mask-isolation.test.ts) and
[local Worker check](../tests/lab/gateway-workerd.ts) before rollout.

### Coding clients

`POST /v1/messages` accepts a Gyblos bearer key or `x-api-key`. If both are
present they must match. `POST /v1/responses` uses the same bearer key as Chat
Completions. Both requests pass through the same account, model, reservation,
rate and spend checks as a chat. One admitted request produces one Activity
entry. The response format does not select a provider or a funding source. Use a
distinct key for each client and verify the exact model ID and permissions
through `GET /v1/models`.

- Managed Chat Completions accepts a string or a nonempty list of strict
  `{"type":"text","text":"..."}` objects in `content`. Preserve part order on
  the bridge. Reject mixed media and extra part fields before reserving credits.
  Check instructions and tools against the context limit even for a short
  prompt.
  [Exercise the four clients](gateway-free-acceptance.md#gateway-clients-and-seller-routes)
  with an isolated buyer and seller.
- Use `max_tokens` for Messages and `max_output_tokens` for Responses. Use an
  explicit limit no greater than 4,096 for coding clients and respect lower
  model limits. Set `CLAUDE_CODE_MAX_OUTPUT_TOKENS=4096` or lower when needed.
- Send text history including prior function calls and their results on every
  turn. Use `store: false` for Responses. There is no stored conversation,
  `previous_response_id` lookup, hosted tool execution, or remote MCP service.
  Confirm tool support on the selected route. A signed block window can refuse
  whole-response tools. The client executes approved functions.
- Input limits apply before and after conversion. Oversized or invalid requests
  are rejected before quota admission. Streaming uses the requested API's SSE
  events. If a stream breaks, keep the request ID and check **Activity** before
  sending more work. Cancelling a stream cannot undo verified consumption.
- Disable client retries. If a Responses call may already have reached a
  provider, a server error can be returned as HTTP 400 with
  `error.code=invalid_prompt` to stop a replay. Inspect `error.gyblos_code` and
  the `x-request-id` header. For `payment_pending_review`, reconcile the
  original reservation before submitting another paid request.
- The buyer may already have approved measured usage before delivery fails. If
  conversion to the client format fails afterward, Activity shows an error with
  the verified cost. A completed charge releases the original hold. Invalid or
  missing approval stays under review. Use the original request ID for support.
  Never replay an uncertain request automatically.
- When a provider returns complete JSON to a streaming Messages or Responses
  call, the Gateway emits the requested event format after receiving the full
  reply. Streaming Responses needs an explicit finish reason, indexed tool
  fragments and a complete tool call before a client can execute it. A bare
  stream terminator does not confirm successful delivery.

Use the
[client examples](../apps/docs/content/docs/buyers/gateway.mdx#agent-clients)
against a local or explicitly approved installation. Run
`node --import tsx --test tests/gateway-clients*.test.ts tests/gateway-messages*.test.ts tests/gateway-responses*.test.ts`
with synthetic keys and fresh test homes for a local contract check.

### Seller routes for a native buyer

The native buyer and wallet-free connector use the same
[seller routes](transports.md) as a direct buyer. With
`GYBLOS_BUYER_TRANSPORT=auto` the connector looks up the pinned node on the
combined feed, follows bounded signed pages and uses the advertised routes. A
welcome offer still needs its signed eligibility policy. Set `iroh` or `https`
to allow only that route. Relay-only mode limits the buyer to Iroh. It conflicts
with an explicit HTTPS-only setting.

The [connector build](../apps/gateway/scripts/connector.ts) includes Iroh when
installed. For an HTTPS-only artifact, run this from the repository root.

```sh
(cd apps/gateway && node --import tsx scripts/connector.ts --without-iroh)
```

Set the buyer to `https` for that build. For dual mode keep the native binding.
Test both paths before serving requests. A connection can change before
dispatch. An uncertain generation must be reconciled against the existing
channel before another attempt.

The Worker setting `"transport": "native"` selects this buyer even when it
reaches a seller over HTTPS. The separate `"transport": "https"` setting selects
the [merchant connector](managed-merchant.md), which has its own configuration.
An inference engine's HTTP API alone cannot speak the Gyblos peer protocol.

### BYOK retries

Apply `0008_gateway_byok_operation.sql` before updating the Worker. The
migration adds the nullable `requests.byok_operation` field and its unique
index. Existing rows have no deduplication key.

On a BYOK chat, generate a fresh `Idempotency-Key` per intended operation (1 to
128 visible ASCII characters, no spaces). The Worker hashes the account, Gateway
API key ID and header together. It checks the quota and claims the operation
atomically in D1 before contacting the provider. It does not forward the header.
A second valid submission with the same identifier, account and key receives
`409 duplicate_request` and the first `x-request-id`, including during a race or
after a provider error. The duplicate consumes no extra quota, adds no activity
row and produces no second provider call. It cannot recover content.

The digest remains with the request during its 30-day activity window. Do not
reuse an identifier for a different prompt, model or provider. The request body
is outside the digest. A different API key, another funding route, an omitted
header or deletion of the original row can allow another charge. Free and
welcome calls do not share this mechanism. Managed credits have a
[separate operation record](#charge-a-request-and-reconcile-the-seller).

### Buyer cache metrics

Apply the generated `0007_request_cached_input.sql` migration before deploying
the updated Gateway. Do not backfill old rows with zero. Roll out the enhanced
readers before seller updates, including for models without a cache price. See
[ADR 0104](adr/0104-cache-measurement.md) and the
[acceptance checks](gateway-free-acceptance.md#cache-read-pricing).

The console's authenticated `/api/console/summary` returns
`recent[].cachedInputTokens` as a nullable subset of input. Activity shows
reported reads and how many requests contributed to the measurement. For a day,
model or key, divide `cachedInputTokens` by `cacheReportedInputTokens` only when
the denominator is positive. `cacheReportedRequests` counts requests with a
usable counter, including explicit zero. Keep ordinary input totals unchanged.
For example, suppose the first request reports 200 reads out of 800 input
tokens, the second reports zero out of 200 and the third has 1,000 input tokens
without a report. The cache read share is 20% (200/1,000), with coverage of two
requests out of three. Total input remains 2,000.

The count comes from the seller or upstream provider. Never infer reads from
latency, matching messages or seller affinity. No count or cache key supplied by
a public caller can set the measured usage. This does not change the funding
route, authorize a discount, or establish physical GPU cache reuse.

### Optional inference performance

Apply the
[Gateway schema](../apps/gateway/migrations/0009_gateway_analytics.sql) before
upgrading the Worker, even when collection stays off. Core request records and
scheduled cleanup use this schema independently. Keep `INFERENCE_METRICS` unset
by default. Set it to `1` on the Worker to collect timing data and show the
account report. Unset it to stop collection and hide the panel. Existing rows
age out with the 30 UTC day request window. The scheduled cleanup also prunes
daily access counters. Verify both tables after cleanup.

The
[measurement contract](gateway-analytics-plan.md#phase-2-measure-inference-consistently)
describes version 1. Each admitted completion schedules one best-effort write.
Authenticated model lists and pre-admission refusals increment separate daily
counters. The console summary batches two initial queries and then reads pages
of 512 rows. If the report fails, the console still shows core usage. Check
coverage and D1 costs before expansion. The product analytics database and
public receipts remain independent.

Count each admitted request once by its Gateway request ID. A shared buyer can
serve multiple accounts on one channel and a single request can have multiple
signed approvals. The number of channel deposits, payment signatures or
analytics deliveries cannot tell you how many requests completed. Check the
terminal outcome even after HTTP 200. An interrupted stream can have a verified
charge without a successful completion. Use the ledger for the charge.

Keep zero-price network requests, welcome grants, managed credits and BYOK
separate. The Worker records free or welcome funding at admission for shared
buyers. A dedicated native buyer selects its offer after admission, so Activity
leaves `funding` null for these calls. Check the catalog and any grant changes
separately. Keep older rows without a recorded source unclassified. The timing
record and [Activity](#buyer-cache-metrics) can describe the same cache reads.
Compare their counts by request ID. Never add them together or add the cache
count to the input total.

### Optional product analytics

The gateway starts with product analytics off (`PRODUCT_ANALYTICS=0`). Keep it
independent of `INFERENCE_METRICS`, console usage, credit reconciliation and
paid inference. The console can read or change a preference at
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
numeric GitHub ID strings, an analytics rate limiter and explicit opt-in are
required. Open registration does not enroll an account. Keep `PRODUCT_ANALYTICS`
off until the receiver is ready and activation has been approved. Never put real
IDs in a repository config. Exclude staff, testers and probes. Preserve the
bindings and schedule during shutdown to finish erasures. See the
[measurement plan](gateway-analytics-plan.md#consent-and-delivery) for
configuration order, retries and limitations.

The optional
[landing integration](gateway-analytics-plan.md#landing-attribution-across-repositories)
uses a one-use fragment that expires in five minutes. The console removes it
immediately. With consent on both sites it can attribute an arrival to a coarse
campaign and referrer. Its independent switches are off by default.

### Private reporting options

Follow the [D1 upgrade checks](#d1-upgrade-checks) on separate local databases
for Gateway, Free Credits and Analytics before the private pilot rehearsal. See
the [analytics runbook](gateway-analytics-plan.md#private-pilot-measurements)
for sample requirements, units, retention, validation and rollout order. An
operator read uses the named `GatewayReports` service binding, never a public
API route.

- `REPORTS_ENABLED=1` permits aggregate reads. Grant this read binding only to
  the private operator Worker. Keep environments separate.
- For optional faster catch-up configure `analyticsQueue` in the local generator
  together with `analyticsService`. Provision a separate private queue per
  environment only after deployment approval. Keep one consumer, one message per
  batch and three retries. A wakeup carries no user data. Without the queue the
  same outbox drains on cron. Keep the maintenance schedule enabled to process
  withdrawals.
- Apply Free Credits migrations through the
  [snapshot](../apps/free-credits/migrations/0004_credit_analytics.sql) before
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
  statement means unknown capital. The reporter never opens a wallet. Check
  individual usage and transfers with the separate
  [private reconciliation procedure](analytics-data-health.md#private-paid-pilot).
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

The native connector uses [payment sessions](payment-sessions.md). It admits one
request by default. Multiple customers can share the operator's buyer and a
single deposit with a seller. Each call has its own Gateway request ID, account
and key attribution, maximum, hold and outcome. A seller can use Ollama, vLLM or
another [supported engine](running-a-node.md). The gateway speaks to a Gyblos
buyer. A bare OpenAI-compatible inference URL does not implement seller
approvals or settlement. For concurrent HTTPS inference, follow the
[merchant setup](managed-merchant.md) with a shared offer and a process on each
side. A batch shares one approval, so a slow or uncertain request can delay the
entire batch.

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
   hex) and a `models` list of 1 to 128 entries. Choose one transport.

   - Omit both `transport` and `capacity` for a native buyer with one slot. To
     opt in to concurrent admission, set `"transport": "native"` explicitly and
     use an integer `capacity` from 1 to 16. Configure the host with the exact
     same number. For example, `"capacity": 4` requires
     `GATEWAY_MANAGED_CAPACITY=4`. A capacity above one without an explicit
     transport is invalid.
   - Use `"transport": "https"` only with a compatible merchant connector, one
     model per channel generation and a negotiated `capacity` of 1 to 200. The
     merchant protocol uses a separate capacity handshake.

   An illustrative model entry follows.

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

   A native model can also specify `cachedInputAtomicPerMtok` as a net atomic
   decimal string between `"0"` and `inputAtomicPerMtok`. Configure it
   consistently across all sellers for the alias. An explicit zero makes reads
   free. Omitting the field keeps the ordinary input price. The merchant HTTPS
   connector can relay an observed count on a live answer but still rejects
   discounted prices. A recovered merchant receipt without a measured counter
   leaves cache usage unknown. Apply the reviewed
   `0006_managed_cached_input.sql` migration before upgrading the Worker. It
   adds nullable `cached_input_rate` and `cached_input` fields to
   `managed_calls`.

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
   | `GATEWAY_MANAGED_CAPACITY`   | Native slot count, decimal 1 to 16 without leading zeros. Defaults to 1 |
   | `GATEWAY_MANAGED_MODELS`     | JSON array of canonical model IDs, without aliases or provider prefixes |

The bridge rejects a host and Worker with different capacity declarations.
Upgrade both sides at capacity one before raising the limit. This is a connector
admission limit across the seller's models. It cannot turn a sequential channel
into a concurrent one. For simultaneous calls on one deposit, a compatible
seller endpoint must advertise a concurrent window in the signed private offer
and the buyer must negotiate it on a new channel. The default seller profile
still serves paid calls sequentially on a channel. The negotiated window, seller
and model capacity, key limits, account limits, transport and the remaining
deposit can all reduce concurrency. A limit of four does not guarantee four
active generations. See the
[channel acceptance checklist](channel-acceptance.md) for the current scope.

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
| `TOPUPS_ENABLED`  | Only the string `1` accepts new top-up orders. The installer sets `0`.                           |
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

An installation that already sells credit must set `TOPUPS_ENABLED=1` when it
upgrades, or sales stop. To pause sales, set `TOPUPS_ENABLED=0`. Customers keep
their balance, can spend it and see their orders. The Worker still credits
payments for orders created earlier, including through webhooks and scheduled
checks. Setting `CREDITS_ENABLED=0` also stops spending, those credits and the
recovery of held amounts, so keep it for emergencies.

If a top-up stays pending, investigate the original order. Keep access to the
receiving account and payment records. Reconcile outstanding orders before
changing the recipient. Never ask a customer to pay again to clear a pending
order. If a payment enters review, investigate the affected account before
authorizing additional spending.

### Optional Stripe Checkout

The installer sets `STRIPE_ENABLED` to `0`. The Worker requires
`CREDITS_ENABLED` and `STRIPE_ENABLED` to equal the string `1` and both Stripe
secrets to be present. A missing or disabled switch prevents new card orders,
webhook processing, manual card checks and scheduled card reconciliation.
Credential provisioning alone cannot enable cards. New card orders also need
`TOPUPS_ENABLED=1`. During the first 30 days of an account, its card orders are
limited to 20 USD a day, paid or not. An order counts for 25 hours. A larger
order returns `429 card_limit_reached`. Each Checkout session closes one hour
after its order, so a late payment cannot exceed the limit. Sessions created
before this limit was deployed stay open for up to 24 hours.
`GET /api/console/credits` returns the amount left as `cardCents`, or `null`
without a limit. Disabling only Stripe keeps separately configured USDC
available.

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
calls share the [configured admission capacity](#configure-a-shared-buyer). The
HTTPS connector can execute multiple calls in one batch.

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

For a managed native model with a configured cache rate, the Gateway reports
`cachedInputMicrosPerMillion` in millionths of USD per million tokens. Compute
the hold at the ordinary input rate. Use only the buyer's verified count to
price cache reads, including for streamed responses. In Chat Completions,
`usage.prompt_tokens_details.cached_tokens` is a subset of
`usage.prompt_tokens`. Clients cannot supply a cache count. Without a reported
count the ordinary input rate applies. Keep invalid evidence in review.

For managed credit requests, Playground sends the reviewed maximum and
`x-gyblos-reviewed-rates` with the input, cached input and output rates in that
order as a JSON array. A missing cache price is `null`, distinct from zero. The
Worker compares the rates against its current catalog before any hold or
dispatch. A mismatch returns HTTP 403 even if the maximum is unchanged. Refresh
the catalog and review the new price. API keys do not require this console
header.

The gateway charges actual usage and releases the rest of the hold after a
verified approval. The approval records the cumulative amount the seller can
claim. Only final settlement proves the on-chain transfer. If a request is
proved unsent, release its hold without charging. When the outcome is unknown,
retain the reservation, identify the affected request by ID and follow
[payment recovery](recovery.md). Avoid automatic replay and preserve the
seller's journals and committed funds. Reconciliation of one seller must leave
unrelated sellers available.

Keep the Worker cron trigger `*/2 * * * *` alongside the hourly cleanup. Every
two minutes it checks up to 12 eligible unresolved holds across native and
merchant HTTPS routes. Keep the original buyer state, delegated key, seller,
transport and model available for reconciliation. The Worker uses the original
rates, including the presence or absence of the cache rate, and the original
maximum stored in D1. Never issue another inference to recover a receipt.

For a native hold, the connector sends a bodyless authenticated
`GET /v1/gyblos/managed-chat` on loopback with `gyblos-managed-receipt: 1`. Use
the original delegated bearer key, `x-request-id`, seller, model, per-request
maximum and all original gross rate headers. This lookup needs no policy
`If-Match` or prompt. A preflight `204` cannot resolve a hold. Only a matching
recorded approval can justify capture. Verify the request, seller, model, usage,
prices, approval amount and ceiling before resolving the hold once. A recovered
approval carries no answer text and does not establish on-chain settlement.

A buyer can finish verifying and recounting a signed final block before the
client loses the last text or the transport closes. A matching durable receipt
can then resolve the original charge after restart. Keep the delivery failure in
Activity. A prefix, a missing or invalid final reveal, or a crash before
persisting the completion leaves no recoverable final receipt on this path. Keep
that hold in review. See the
[delivery tests](../tests/buyer-managed-undelivered.test.ts).

The [merchant connector](managed-merchant.md) can recover an observed cache
subset from an acknowledged line. Older rows without this measurement retain
unknown coverage. This observation does not change the merchant price.

After a lost connection to the connector or a remote timeout the buyer may have
committed a
[verified zero-charge record](managed-channel-lab.md#verify-a-cancelled-native-request)
with the release of the original reservation. A seller can confirm zero usage
after receiving the request. A timeout alone does not establish the outcome.
Upgrade the buyer, connector and Worker together. The authenticated receipt
lookup can then return an internal 422 with a bound zero-charge result. Both
readers must verify the original ID, seller, model, maximum and prices. A bare
status, a retryable release or an absent record is insufficient. A matching
result releases the hold once. Keep the original delivery outcome in Activity. A
sweep can check the request after the 60-second delay. Its two-minute schedule
and bounded batch make that delay a minimum.

The buyer keeps up to 128 recent approvals and 128 proven releases independently
in its private delegated-key ledger. Use one dedicated buyer ledger per native
seller, across all aliases, under one Gateway D1 database. The Worker counts
unresolved holds plus the larger of captures and releases following the oldest
unresolved hold in `credit_ledger.seq` order. With no open holds, past
completions consume no slots. At 128 it pauses new work on that route. An
eligible alternative remains available. Otherwise the request gets 429 before
dispatch. The earlier review deadline still applies. Recover the oldest pending
approvals to resume admission. The buyer reserves storage for pending
completions within its 256 KiB ledger. It can decline new keys or work before
that count limit. Neither action removes a pending charge.

Retain the original credentials and buyer volume while holds exist. The guard
cannot restore lost volumes, approvals evicted by previous builds, or evidence a
buyer never recorded. Keep the D1 credit records independently of the buyer's
rolling history. See [approval recovery](adr/0107-managed-approval-recovery.md).

A missing, ambiguous or mismatched receipt leaves the hold in place. A native
lookup cannot establish that a request was unsent solely because no record was
found. Preserve the original request ID and follow [recovery](recovery.md). Keep
all other requests separate. A merchant HTTPS receipt uses its own batch
evidence and can release a hold with verified non-dispatch.

## D1 upgrade checks

Gateway, Free Credits, Discovery and the optional Analytics Worker have
independent D1 histories. Use the exact release checkout for these checks.
Verify the intended account, environment and binding for each database. Keep a
recoverable backup and a record of pending work before any change. Remote
changes require separate approval.

1. Run the local schema and populated upgrade tests from the repository root.

   ```sh
   pnpm --filter @gyblos/gateway --filter @gyblos/free-credits --filter @gyblos/discovery-index --filter @gyblos/analytics db:check
   node --import tsx --test tests/drizzle-migrations.test.ts tests/gateway-d1-upgrades.test.ts tooling/d1-preflight.test.ts
   ```

2. For each service, obtain the complete ordered list of applied migration
   filenames from its authorized operator. Use only the names in application
   order, including the `.sql` extension. Keep them in a local JSON array. Do
   not sort the list, omit unknown entries or use an empty list to stand in for
   missing history. Use `[]` only for a verified empty database.

   The local check reads that array on standard input and prints the remaining
   filenames. For example, a credits database through the expiry migration has
   this history.

   ```sh
   printf '%s\n' '["0000_free_credits.sql","0001_welcome_balance.sql","0002_welcome_expiry.sql"]' |
     node --import tsx tooling/d1-migrations.ts preflight apps/free-credits
   ```

   Use `apps/gateway`, `apps/analytics` or `apps/discovery-index` with the
   corresponding database's list. Exit code zero with empty output means every
   checked-in name is present. The command runs locally and executes no SQL. It
   cannot establish which database supplied the list or verify the applied
   schema.

3. Stop if the command fails, the local schema checks fail, the applied objects
   differ from the reviewed migrations, or the history is incomplete. Compare
   the stored release files and their checksums with the repository history.
   Preserve every applied name and its original contents. Reconcile any
   divergence separately before continuing. Never rewrite migration records,
   replay a column addition or discard an existing database.

For the combined analytics build, the Gateway history appends one migration
after `0008_gateway_byok_operation.sql`. Credits appends one after
`0003_cache_input_rate.sql`. The private Analytics receiver owns a separate
history. A database using an earlier experimental analytics sequence can have
the same final columns but different migration names. Treat that history as
divergent. Do not run the new sequence against it.

To compare offline, replay each original history and the candidate independently
in empty SQLite databases. Run integrity and foreign-key checks. Compare column
names, types, defaults, nullability, primary keys and generated columns, foreign
keys, ordered indexes, uniqueness, views and triggers. Require each expected
attribute to survive. Check populated fixtures separately with
[the upgrade tests](../tests/gateway-d1-upgrades.test.ts). A schema match alone
cannot establish which migrations a remote installation has applied.

Review each applicable path before upgrading its Worker.

| Service                                                                               | Supported starting point                                                               | Expected change                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Gateway](../apps/gateway/migrations/)                                                | Fresh database or an exact prefix starting at `0000_gateway.sql`                       | Apply remaining files in order. From `0004_gateway_cohorts.sql`, `0005` adds campaign assignments, `0006` adds managed cache fields, `0007` adds request cache counts and `0008` adds the unique BYOK operation index. Apply `0009_gateway_analytics.sql` for timing, consent, delivery and reporting.                                             |
| [Welcome credits](free-credits.md#upgrade-an-existing-credit-service-for-cache-reads) | Fresh database or the complete history through `0002_welcome_expiry.sql` or later      | `0003_cache_input_rate.sql` preserves ordinary pending reservations. `0004_credit_analytics.sql` adds grant reporting and the `credit_usage_totals` view.                                                                                                                                                                                          |
| [Analytics](../apps/analytics/migrations/)                                            | Fresh database or an exact prefix starting at `0000_analytics_events.sql`              | Apply the remaining migrations in order through `0008_prepared_reports.sql`. This database has its own event and reporting tables.                                                                                                                                                                                                                 |
| [Discovery](discovery-index.md#seller-policy-declarations)                            | Fresh database or the matching discovery history through `0015_open-registrations.sql` | `0016_seller_policy.sql` adds an optional policy declaration. Earlier catalogs retain their signed bytes with unknown policy. `0017_seller_https_routes.sql` adds route proof and sequence fields. `0017_catalog_renewals.sql` adds the catalogs that wait for their presence. Reconcile private `0016_cache_input_rate.sql` histories separately. |

For a nonempty Discovery history before `0015`, preflight stops without
suggesting SQL. Complete the
[coordinated Discovery upgrades](discovery-index.md) before repeating preflight.
A fresh database can apply the full sequence.

A private Gateway history with `0005_inference_timings.sql` or a Free Credits
history with `0003_credit_usage_totals.sql` does not match this release.
Reconcile it before upgrading, even when the same tables or views already exist.

An installation already at the matching release history needs no schema change.
Before resuming traffic, compare key permissions, active holds, open managed
calls and outstanding credit reservations with the pre-upgrade record. Preserve
an unknown cache count as `NULL`. Check that existing keys have gained no
spending permissions and unresolved requests still have their recovery records.
The [local rehearsal](../tests/gateway-d1-upgrades.test.ts) uses in-memory
SQLite. An operator must verify the target installation separately.

## Maintenance and recovery

For managed accounts, reconcile pending top-ups, outstanding holds and seller
approvals before retiring any account, connector or channel. Disable new
spending by revoking the affected keys, retain the same database and keep the
buyer state available for recovery. A balance shown in the dashboard is separate
from the amount committed to a seller. Neither can be reconstructed from the
30-day activity view.

Keep the project name, account IDs and Worker secrets on upgrade. Preserve any
buyer volumes and bridge credentials. Review changes to `wrangler.jsonc` against
your private config and follow the [D1 upgrade checks](#d1-upgrade-checks)
before any approved migration. Deploy the Worker and rebuild any connectors from
the same revision. Keep the prior image until health, sign-in and the model
catalog are verified. Generate schema changes only with
`pnpm gateway:db:generate` from the root and review the generated history before
applying it. Never edit an applied migration.

For an existing private Worker, include `nodejs_compat`, `fetch_redirect_error`
and `enable_request_signal` in `compatibility_flags`. With the pinned
compatibility date, `fetch_redirect_error` lets GitHub web login, Stripe and
Solana RPC requests reject redirects without following them.
`enable_request_signal` lets the Worker handle client disconnects. Verify all
three flags on the version receiving traffic. Neither flag enables billing or
Stripe.

If the dedicated buyer is unavailable, check the container state, the configured
origin and the phase of any sanitized diagnostic. Reconnect with the same
volume. A failed native request does not reroute to a paid service.
External-enabled keys can continue to work during a buyer outage. If the buyer
session has expired, the owner can sign in again. Signing out of the console
does not revoke application keys or delete the node's renewable login.

If a shared slot loses its session, stop the affected service, repeat the
operator login with the original volume and start it again. A customer cannot
renew that session through the dashboard. During an outage, check one working
zero-price listing before attributing an empty catalog to the bridge.

Removing an invitation while public signup is enabled still permits a public
GitHub registration. To restrict the entire deployment to invitations, disable
open signup first. To remove private access, remove the numeric ID from the
Worker invitation list and stop that user's dedicated connector if present.
Revoke API keys and upstream credentials before retiring an account. Protect old
volumes and backups. Loss of the volume may prevent recovery of a node-bound
welcome credit. Rotate a bridge secret in the Worker and its one connector
together, then restart the connector. Rotating the session secret requires fresh
logins. To rotate the provider encryption key, remove active connections first,
rotate the key and have each owner reconnect. Revoke compromised provider keys
at their issuer.
