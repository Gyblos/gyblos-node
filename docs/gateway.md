# Run a private Gyblos gateway

One Cloudflare Worker serves the console, a small OpenAI-compatible API and a
Better Auth session for each invited user. A Durable Object routes requests to a
dedicated outbound buyer connection for each numeric GitHub ID. Keep the buyer
on a Linux machine with persistent storage. The buyer uses native Iroh and the
existing GitHub buyer issuer. See [ADR 0076](adr/0076-hosted-gateway.md) and the
[app layout](../apps/gateway/README.md).

This is an invitation-only pilot. The operator handles requests in transit and
can decrypt connected provider credentials. Review the
[privacy disclosure](../apps/docs/content/docs/reference/data-and-privacy.mdx#gateway)
and run a small trusted installation first. The existing desktop and CLI buyers
continue to run locally and have separate identities, keys and histories.

## First installation

Use the repository's Node and pnpm versions, a Cloudflare account with D1,
Workers, SQLite-backed Durable Objects, rate limiting and a zone for custom
domains, and a Linux Docker host with Compose v2. Agree on who can administer
the database, Worker and Docker daemon. Permit outbound HTTPS, WSS and buyer
network traffic. The connector publishes no port. All remote actions in a Gyblos
environment require the founder's approval. Independently hosted deployments
need their own account owner's approval.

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

3. Edit `apps/gateway/gateway.private.json` locally. Keep the file private.

   | Field                    | Meaning                                                                                                                           |
   | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
   | `name`, `databaseId`     | The new Worker and D1 name and the UUID from the create command                                                                   |
   | `consoleHost`, `apiHost` | Bare HTTPS hostnames in your zone, without a path or scheme. They may match.                                                      |
   | `accounts`               | A nonempty list of unique GitHub handles and verified numeric IDs as decimal strings. Each account needs one dedicated connector. |
   | `sellers`                | Exact free offers you control or trust. Use one model ID per entry. Leave empty for connected providers only.                     |
   | `welcome`                | Leave false unless you are operating a deployment approved for the existing Gyblos campaign.                                      |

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
   are reserved for explicit external routes.

4. Generate settings once from the repository root.

   ```sh
   pnpm gateway:init
   ```

   This reads the private plan and the checked-in Worker template and creates
   `apps/gateway/wrangler.private.jsonc` and a private
   `apps/gateway/.wrangler/pilot/` directory. The directory contains
   `secrets.json`, `compose.json` and one `buyer-<id>.env` per account. The
   command refuses to overwrite existing settings. Back up the generated files
   encrypted and restrict the private directory to the operator. Wrangler's
   cache is disposable only after these files are secured. Keep all these files
   out of version control, build contexts, logs and chat. Review the routes, D1
   name and database ID before deployment.

5. Apply the checked-in Drizzle migrations only to the new D1 database. Deploy
   the Worker with its three secret bindings from the application directory.

   ```sh
   cd apps/gateway
   pnpm exec wrangler d1 migrations apply my-inference-gateway --remote --config wrangler.private.jsonc
   pnpm exec wrangler deploy --config wrangler.private.jsonc --secrets-file .wrangler/pilot/secrets.json
   ```

   `AUTH_SECRET` signs Better Auth cookies. `BYOK_MASTER` is an independent
   base64-encoded 32-byte AES key. `ACCOUNTS` is a JSON string with one login,
   ID and random bridge credential per invite. The separate Worker secret
   bindings keep those values out of public assets. The dashboard exposes
   exactly the device and sign-out operations it needs. Better Auth's generic
   management endpoints are not mounted.

6. On the buyer host build the dedicated image from the repository root. Only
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
- With an invited GitHub account, use the device flow in the console and return
  to the same tab. The connector uses the existing node-bound buyer session. The
  numeric account match is required before Better Auth can sign the browser in.
  A single invitation skips the handle field.
- Try a free model in Playground and an application key via the
  [client guide](../apps/docs/content/docs/buyers/gateway.mdx). Substitute your
  API host. In Activity, filter by status and open the request with the arrow at
  the end of its row. Match the request ID to the `x-request-id` header. Check
  the daily allowance on Overview and switch between 7 and 30 UTC days. Revoke
  the test key and verify it returns 401. Never log the key or the request body.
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
  Each catalog entry identifies its `funding` as `free`, `welcome` or `byok`.
  The list also reports whether the buyer is `connected` and whether a fresh
  GitHub sign-in is needed through `loginRequired`. External providers can
  remain available while the buyer reconnects. The browser scopes its actions to
  the numeric account ID it loaded and discards local workspace state when that
  identity changes in another tab. The small Chat Completions subset accepts
  text conversations and forwards supported tool fields to the chosen model.
  Streaming uses SSE. The connector has one native execution slot. Two admitted
  chats may be active per account. Each request has a 225-second deadline. Input
  is bounded at 512 KiB and responses at 4 MiB. Request at most 4,096 output
  tokens. The default is 512. Model, seller and credit constraints may lower the
  limit.
- There are 16 active keys per account, 100 daily requests by default per key
  and 250 per account including Playground. An atomic D1 reservation checks
  ownership, revocation and limits before dispatch. An admitted failed or
  cancelled request still consumes one slot for the UTC day. Key limits count
  requests and cannot cap a provider invoice.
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
  and the remaining balance. Gyblos payment channels and wallet deposits are
  outside this application. Direct provider requests use `openai/<model>`,
  `openrouter/<model>` or `anthropic/<model>` and the configured model must
  match exactly. One model is configured per provider. A request never falls
  back across providers.
- The Worker stores no conversation content in D1. It stores Better Auth session
  data, key records, encrypted connections, key and model usage, request IDs,
  HTTP outcomes, duration and time to first token. Unknown counts stay null. The
  dashboard shows 30 UTC days, the most recent 80 requests and up to 80 groups
  in each breakdown. Hourly cleanup prunes old request metadata, revoked keys
  after the history window and expired sessions, and marks overdue reservations
  interrupted. Infrastructure backups have a separate lifecycle. Connector
  diagnostics use bounded codes. Do not enable request logging or trace payload
  capture.

## Maintenance and recovery

Keep the same project name, dedicated volume, account ID, bridge credential and
Worker secrets on upgrade. Review changes to `wrangler.jsonc` against your
private config, apply any new migrations to the correct D1 database, deploy the
Worker and rebuild the connector from the same revision. Keep the prior image
until health, sign-in and a free request are verified. Generate schema changes
only with `pnpm gateway:db:generate` from the root and review the generated
history before applying it. Never edit an applied migration.

If the buyer is unavailable, check the container state, the configured origin
and the phase of any sanitized diagnostic. Reconnect with the same volume. A
failed native request does not reroute to a paid service. External-enabled keys
can continue to work during a buyer outage. If the buyer session has expired,
the owner can sign in again. Signing out of the console does not revoke
application keys or delete the node's renewable login.

To remove access, remove the numeric ID from the Worker invitation list and stop
that user's dedicated connector. Revoke API keys and upstream credentials before
retiring an account. Protect old volumes and backups. Loss of the volume may
prevent recovery of a node-bound welcome credit. Rotate a bridge secret in the
Worker and its one connector together, then restart the connector. Rotating the
session secret requires fresh logins. To rotate the provider encryption key,
remove active connections first, rotate the key and have each owner reconnect.
Revoke compromised provider keys at their issuer.
