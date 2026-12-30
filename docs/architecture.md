# Architecture

Gyblos Node is a pnpm workspace of small TypeScript packages, nine apps, a
BoardUI design-review workspace and a lab. This page explains how they fit
together: which package owns what, the dependency rule, how a request flows
between a buyer and a seller, and where local data lives.

- The wire format is specified in
  [packages/protocol/SPEC.md](../packages/protocol/SPEC.md).
- Technology choices are in [stack.md](stack.md).
- Where the layout is going is in
  [target-architecture.md](target-architecture.md), a decided direction that
  changes nothing described here.
- The repository rules (layers, imports, standalone packages) are in
  [AGENTS.md](../AGENTS.md#layers-and-ownership). Where a new module goes is in
  the [gyblos-code-map skill](../.agents/skills/gyblos-code-map/SKILL.md).

## Packages

`pnpm-workspace.yaml` registers `packages/*`, `apps/*`, `lab/harness` and
`design/boardui`. The layer of each `packages/*` package comes from
`tooling/boundaries/config.ts`.

| Package                      | Layer         | Responsibility                                                                                                                                                                                                                                                                                   |
| ---------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/protocol`          | protocol      | Wire contracts: canonical JSON, signing domains, Iroh ALPNs, error codes, the model catalog, golden vectors. Ports: `Engine`, `PaymentClient`, `PaymentServer`, `ExecutionPolicy`, telemetry. No SDKs.                                                                                           |
| `packages/core`              | core          | Pure policy: pricing and metering, offer trust (`offers`), free admission, control admission and quotes, seller selection (`seller-selection*`), public receipt policy, shared engine HTTP helpers. No SDKs.                                                                                     |
| `packages/config`            | config        | Operator values: chain facts per network (`chain.ts`, the only file that uses `@x402/svm`), devnet addresses, ports, limits, relay, discovery index and collector URLs, `GYBLOS_*` names, home layout (`home*.ts`).                                                                              |
| `packages/runtime`           | runtime       | Platform helpers: atomic JSON writes, private rotating logs, processes, memory probes, the loopback `Host` guard, rate-limit IP keys (`ip-key`), the diagnostic envelope.                                                                                                                        |
| `packages/sdk-analytics`     | sdk-analytics | Private event contracts for the gateway and analytics Worker. Only dedicated CLI and Desktop adapters can import the local timing entry in those apps. See the [analytics plan](gateway-analytics-plan.md).                                                                                      |
| `packages/worker`            | worker        | Cloudflare Worker support shared by the Worker apps: the D1 ORM client, Worker binding guards, rate limiters with fail-closed checks, the static error envelope, strict JSON and UTF-8 request steps, and the https or loopback check. Imports no workspace package; only Worker apps import it. |
| `packages/inference`         | inference     | The SDK-free execution lifecycle and conversation pipeline over protocol ports. Node supplies engines, economic policy and observation.                                                                                                                                                          |
| `packages/engine-ollama`     | adapter       | Ollama client as an `Engine`, with the pinned tokenizer and model constants.                                                                                                                                                                                                                     |
| `packages/engine-openai`     | adapter       | OpenAI-compatible chat completions client as an `Engine` (also LM Studio and other compatible servers).                                                                                                                                                                                          |
| `packages/engine-anthropic`  | adapter       | Anthropic Messages API client as an `Engine`.                                                                                                                                                                                                                                                    |
| `packages/payments-upto`     | adapter       | Payment sessions over the x402 SDK's batch-settlement scheme: buyer and seller channels, renewal, recovery and their durable journals, and the payer's withdrawal through `x402-upto-metered`. See [payments.md](payments.md).                                                                   |
| `packages/x402-upto-metered` | standalone    | Reads and withdrawal for x402 payment channels on Solana (Apache-2.0). Imports no workspace package; only `payments-*` adapters import it.                                                                                                                                                       |
| `packages/transport-iroh`    | adapter       | Iroh direct and relay endpoints. The control, free and payment channel clients and servers operate on the protocol's peer interfaces.                                                                                                                                                            |
| `packages/transport-https`   | adapter       | Authenticated HTTP/2 streams, TLS channel binding and peer endpoints for HTTPS sellers and buyers.                                                                                                                                                                                               |
| `packages/identity`          | adapter       | Bounded read-only resolution in the 8004 agent registry ([identity.md](identity.md)).                                                                                                                                                                                                            |
| `packages/discovery-http`    | adapter       | Discovery index client; re-verifies every untrusted record ([discovery.md](discovery.md)).                                                                                                                                                                                                       |
| `packages/telemetry-file`    | adapter       | Content-free telemetry to the private rotating log ([telemetry.md](telemetry.md)).                                                                                                                                                                                                               |
| `packages/telemetry-otel`    | adapter       | Bounded aggregate metrics through an injected OpenTelemetry exporter. Not composed by the node ([telemetry.md](telemetry.md#opentelemetry-adapter)).                                                                                                                                             |
| `packages/telemetry-console` | adapter       | Content-free telemetry through an injected write callback.                                                                                                                                                                                                                                       |
| `packages/node`              | node          | The local-node library for both roles. It composes adapters into the seller (offers, free execution, payment sessions, control, receipts, registration) and the buyer runtime, and owns `config.toml` parsing.                                                                                   |
| `packages/buyer`             | buyer         | Buyer orchestration over node: selection, discovery, routing, payment sessions, the buyer endpoint and buyer API keys. Imports no app.                                                                                                                                                           |

The local `@x402/svm` patch that payment sessions rely on is described in
[payments.md](payments.md#local-x402svm-patch).

## Apps

Apps are independent executables. They never import each other. One deliberate
build-time composition exception is part of the desktop build:
`apps/desktop/scripts/build.ts` stages exactly
`apps/buyer/src/desktop-worker.ts` as the buyer-owned utility executable. The
boundary checker permits only that cross-app source/target pair as a build
entrypoint; the exception is not an import license.

| App                      | Run with                                                 | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------ | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/node`              | `pnpm gyblos <command>`, `pnpm node:start`, `pnpm buyer` | The seller daemon and the `gyblos` CLI (`seller start`, `doctor`, `logs`, `config validate`, `seller init/status/register/service`). Installs a systemd or launchd service. Its `buyer-*.ts` modules are the buyer command line over `packages/buyer`, which owns the buyer endpoint ([buyer-init.md](buyer-init.md)).                                                                                                                                                                                                                                                                                                                                                                                      |
| `apps/buyer`             | `pnpm desktop:build`                                     | The desktop app's buyer utility process over `packages/buyer` ([desktop.md](desktop.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `apps/desktop`           | `pnpm desktop:start`, `pnpm desktop:package`             | The desktop app (Electron): Chat, wallet, buyer API keys, activity and payments over a separately bundled local buyer ([desktop.md](desktop.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `apps/discovery-index`   | Cloudflare Worker                                        | The discovery index, one per network: `discovery.gyblos.com` (devnet) and `discovery-mainnet.gyblos.com` (mainnet) (Hono, D1). Verifies records only through protocol ([discovery-index.md](discovery-index.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `apps/metrics-collector` | Cloudflare Worker                                        | The metrics collector at `collector.gyblos.com` (Hono, D1): receives signed receipts and observations, builds aggregates and serves public stats ([metrics-collector.md](metrics-collector.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `apps/analytics`         | Private Cloudflare Worker                                | [Product analytics](gateway-analytics-plan.md) accepts gateway intents and facts over separate service bindings and owns an isolated D1 store.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `apps/analytics-admin`   | Private operator Worker                                  | [Analytics dashboard](gateway-analytics-plan.md#phase-3-private-operator-dashboard) renders fixed aggregate reports over named service bindings. No direct database binding.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `apps/gateway`           | Cloudflare Worker and outbound Node connector            | The [hosted gateway](gateway.md) serves a console, Better Auth, D1 credit accounting and BYOK. Only `src/edge` uses Worker support. Only `src/host` imports the buyer and composes the native [merchant](managed-merchant.md) processes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `apps/buyer-auth`        | Cloudflare Worker                                        | The [buyer authentication service](buyer-auth.md) owns GitHub device login, renewal, revocation and short-lived node credentials in a dedicated D1 database.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `apps/free-credits`      | Cloudflare Worker                                        | The welcome credit Worker verifies buyer-auth assertions for explicit claims, Gyblos-signed grant tokens and per-use reservations with designated sellers (Hono, D1). Moves no USDC ([free-credits.md](free-credits.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `apps/rpc-proxy`         | Cloudflare Worker                                        | The Gyblos mainnet Solana RPC proxy at `rpc.gyblos.com`: passes allowed JSON-RPC calls from a signed-in buyer to the provider unchanged, with a buyer session check and rate limits (Hono, a Durable Object daily budget). Operator steps are in [rpc-proxy.md](rpc-proxy.md); the trust decision is [ADR 0032](adr/0032-gyblos-rpc-proxy.md).                                                                                                                                                                                                                                                                                                                                                              |
| `apps/receipt-collector` | `pnpm --filter @gyblos/receipt-collector start`          | The local receipt receiver: a private loopback receiver for testing, with bounded retention ([receipts.md](receipts.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `apps/model-verifier`    | `pnpm model-verifier verify`                             | Checks that a seller's free offer serves the model it declares, as an external buyer, and signs a `pass`, `fail` or `inconclusive` result ([model-verifier.md](model-verifier.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `apps/seller-probe`      | `pnpm seller-probe --once`                               | The Gyblos-run, wallet-free buyer that asks each free offer one short private question and uploads its figures as probe data; the only app besides the buyer executables that imports `packages/buyer` ([seller-probe.md](seller-probe.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `apps/docs`              | `pnpm docs:dev`, `pnpm docs:build`                       | The public docs site at `docs.gyblos.com`: a Fumadocs static export in English and Spanish ([README](../apps/docs/README.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `apps/explorer`          | `pnpm explorer:dev`                                      | The public metrics explorer at explorer.gyblos.com: a server-rendered Next.js app on Cloudflare Workers that reads, for the Solana network chosen in its header (devnet, and mainnet once the Worker var `EXPLORER_MAINNET` is `on`), that network's metrics collector stats API (on-chain settlements included) and discovery index, the index through a scheduled run every 2 minutes into a KV snapshot per network. Pages: `/` (Network), `/sellers`, `/models`, `/transactions`, `/stats`, `/sellers/<NodeId>`, `/models/<slug>`, `/transactions/<id>`, `/channels/<address>` and `/addresses/<address>`; `/search?q=` answers the header search; old `/` links to a moved table redirect to its page. |

The Explorer’s model and seller detail pages also read advertised price history
directly from the discovery index through `GET /v1/offers/history`, to say since
when each offer has its current price, and its Network page reads the sellers
online per day in the chosen zone through a `GET /v1/network/history` window cut
at midnight in that zone. The scheduled discovery read uses
`GET /v1/models/catalog`, so every model shows the catalog's lab and family logo
and, once Gyblos classifies it, its categories; search matches a model id, lab,
family name or category, and `/models?category=<category>` filters the Models
table by one category. These live reads are separate from the scheduled
discovery snapshot.

The Explorer shows times in the visitor's time zone or in UTC. A Local/UTC
switch in the footer stores the choice in the `gyblos_tz` cookie: the browser's
IANA zone name with the mode, or only the mode in UTC mode, kept for one year.
Server components read the cookie once per request and format every time in that
zone, falling back to UTC when the cookie is missing, blocked or names an
unknown zone; chart and table days start at midnight in that zone, except the
figures published only per complete UTC day. The cookie carries no identifier
and is not stored by the server; the public privacy page lists it.

The network works the same way through the `gyblos_network` cookie, set by the
header selector. A link with a valid `?network=devnet` or `?network=mainnet`
also sets it: `apps/explorer/middleware.ts` writes the cookie on the request and
the response, and ignores any other value. It stays a `middleware.ts` file
because OpenNext's Cloudflare build marks the Node `proxy.ts` as experimental.

Deploying a Worker or publishing a site is a maintainer action; see
[public-decisions.md](public-decisions.md).

## Other top-level directories

| Path                                    | What it holds                                                                                                                                                                                                                                                   |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lab/`                                  | Validation outside the product: `harness`, `tools` and the historical `evidence` ([lab/README.md](../lab/README.md)).                                                                                                                                           |
| `tests/`                                | Product and lab test suites ([tests/README.md](../tests/README.md)). Standalone packages keep theirs in `packages/<name>/test/`.                                                                                                                                |
| `tooling/`                              | The boundary checker, lint rules, skills tooling, native and npm builds, the D1 load scripts (`d1:analytics`, `d1:bench`), the private [growth report](growth-report.md) (`growth:report`), and the [AI security review](../tooling/security-review/README.md). |
| `examples/`                             | Sample seller `config.toml` files ([configuration.md](configuration.md)).                                                                                                                                                                                       |
| `Dockerfile`, `docker/`, `compose.yaml` | The Docker seller image and its entrypoint ([running-a-node.md](running-a-node.md#docker)).                                                                                                                                                                     |
| `install.sh`                            | The seller install script ([running-a-node.md](running-a-node.md#install-script)).                                                                                                                                                                              |
| `scripts/`                              | Release and installer publishing scripts, run by maintainers.                                                                                                                                                                                                   |
| `patches/`                              | Dependency patches, each justified in `docs/payments.md`.                                                                                                                                                                                                       |

### `design/boardui`

`design/boardui` (`@gyblos/boardui-catalog`) is Explorer design-review tooling
outside the product runtime. It owns the catalog `sync`, `typecheck` and
`preview` commands used to review upstream BoardUI sources before Explorer
adoption; the exact `boardui` CLI version and the workspace lockfile keep that
review tooling reproducible. The detailed procedure stays in
[design/boardui/README.md](../design/boardui/README.md); shipped Explorer
component and shadcn-registry ownership stays in
[apps/explorer/DESIGN.md](../apps/explorer/DESIGN.md).

`tests/` and `tooling/` may import any layer except `packages/worker`, which
only the Worker apps import. Product code never imports `lab/`, `tests/` or
`tooling/`. "Gate" is a lab word only.

## Worker support

`packages/worker` holds the Worker code that `apps/analytics`,
`apps/discovery-index`, `apps/metrics-collector`, `apps/buyer-auth`,
`apps/free-credits`, `apps/gateway/src/edge` and `apps/rpc-proxy` share: the D1
ORM client, binding guards, rate limiters, the static error envelope, the JSON
and UTF-8 request steps and the https check. It imports no workspace package,
and only the Worker apps may import it. These decisions and assumptions live
here because the shared files carry no comments:

- Request text is decoded as strict UTF-8 with its byte-order mark kept, so a
  leading BOM reaches `JSON.parse`, which rejects it.
- Where a body is parsed and depth-checked (the discovery index record and the
  collector uploads), nesting is walked with an explicit stack rather than
  recursion, so a deeply nested body is rejected before it can exhaust the call
  stack. The small registration, profile and GitHub-claim bodies (512 B to 1
  KiB) skip the depth walk; their size caps bound the nesting.
- A rate limiter that refuses, throws or rejects counts as limited (fail
  closed). The shared check admits only an explicit `success: true`; the metrics
  collector keeps its own truthy check until it moves to the shared one.
- Plain http is accepted only for a loopback host while the app runs in
  development. Deployed Workers set `development: false`.
- Per-client rate limits are keyed by the `CF-Connecting-IP` address (IPv6
  reduced to its /64 prefix; the key logic lives in `packages/runtime`). A
  missing header puts every such request in one shared bucket. The collector's
  node limit is keyed by node id. The discovery read budget and the collector's
  global budget use fixed keys; the collector's stats read budget is per
  address. This assumes Cloudflare sets `CF-Connecting-IP` on every request that
  reaches the Workers; the repo does not verify this.

## Dependency rule

```text
protocol ◀── core ◀── inference / adapters ◀── node ◀── apps
   ▲ config and runtime are shared support above protocol
   ▲ worker is independent support, imported only by the Worker apps
```

The full rule set is in [AGENTS.md](../AGENTS.md#layers-and-ownership).
`pnpm boundaries` (part of `pnpm lint`) enforces it statically without running
source: dependency-cruiser checks imports, and the checker statically enumerates
executable JavaScript and TypeScript app build entrypoints for cross-app
composition. Build composition is analyzed for the documented pnpm package
scripts, where esbuild's working directory is the app package root; direct
invocation outside that contract is not a supported build path. esbuild
composition may use only direct named root imports of `build`, `buildSync` or
`context`; namespace, default, deep-path, re-exported or runtime-loaded
references fail closed, including dynamic import, CommonJS loading,
`createRequire`, loader-hook registration, builtin-module factory access and
directly referenced dynamic code execution (`eval`, `Function` or `node:vm`).
Entrypoint options must be direct literals on the call, with literal
in-repository executable input files. Input- or resolution-altering options
(`stdin`, `inject`, `alias`, `loader`, plugins, TypeScript path remapping and
working-directory configuration or mutation) and unknown options fail closed, as
do indirect, dynamic, computed, absolute or platform-specific forms. This is a
source-governance check, not a runtime sandbox: it does not prove behavior under
deliberate runtime metaprogramming (for example prototype or reflected
global-capability access), dynamically constructed code, child processes or
workers, and non-code asset dependency graphs. The checker skips private and
generated paths, and fails on any violation or analysis error. `--json` prints a
structured report; `pnpm tooling:test` tests the checker and the lint rules.

`pnpm reachability` reports the opposite direction: every module under `apps/`
and `packages/` that no product entrypoint reaches. Entrypoints are the seller
daemon and `gyblos` CLI, the buyer and desktop executables, the Workers, the
Next application directories, the Next `middleware.ts` and `next.config.ts`
convention files of every app whose manifest depends on `next`, framework
`*.config.ts` files, and the app script directories plus any local script under
`apps/` that a root or `apps/*` `package.json` command names; a declared
entrypoint that does not exist fails the report (exit 1) instead of silently
orphaning its imports. Each unreachable module is listed with its byte size, the
non-product roots that do reach it (`tests`, `lab`, `tooling`) or `no root` when
nothing imports it, and the number of test files that reach it. The report
itself never changes the exit status.

`pnpm reachability:check` (`--gate`) is the same analysis as a gate, and
`pnpm lint` runs it. It fails on every module under `apps/` or `packages/` that
no product entrypoint reaches, whether or not tests, lab or tooling import it,
and on every exemption that no longer covers an unreachable module. An
unreachable module that cannot be deleted yet goes in `REACHABILITY_EXEMPTIONS`
in
[tooling/boundaries/reachability-exemptions.ts](../tooling/boundaries/reachability-exemptions.ts)
with the module path, a one-line reason and the date the exemption was added; an
entry with no reason or no `YYYY-MM-DD` date fails the gate, and so does a stale
entry. A module nobody references is deleted with its tests, exports,
documentation and workspace entries in the same change; the gate is where the
backlog becomes visible, not where it is parked.

### Where `@gyblos/*` comes from

Every `@gyblos/*` package is a private package in this repository. A dependency
such as `"@gyblos/protocol": "workspace:*"` tells pnpm to link the local
package. An import like `@gyblos/protocol/errors` resolves through the
`./errors` entry in `packages/protocol/package.json` to
`packages/protocol/src/errors.ts`. There is no TypeScript path alias or
generated code behind it.

## Runtime picture

```text
buyer machine                                  seller machine
packages/buyer (endpoint, loopback) ── Iroh or HTTPS ──▶ apps/node → packages/node seller
  via apps/buyer or apps/desktop                        ├─ shared control and free execution
                                                        ├─ paid execution via payment sessions (whole response or blocks)
                                                        └─ the seller's own engine (from config.toml)

                both sides ──HTTPS──▶ discovery.gyblos.com or discovery-mainnet.gyblos.com (signed public records)
                both sides ──HTTPS──▶ collector.gyblos.com or collector-mainnet.gyblos.com (signed receipts and observations, release builds)
```

The local buyer API listens on loopback. A seller can accept Iroh, authenticated
HTTPS or both in the same process. The two listeners share offer admission,
identity, usage ceilings and financial state. The operator runs the engine
separately and keeps its API private. See [peer transports](transports.md) and
[running a node](running-a-node.md).

A request flows like this:

1. The buyer finds sellers in the discovery index and verifies every record
   ([discovery.md](discovery.md)).
2. It asks candidates for signed quotes over the control channel and picks one
   ([Seller selection](#seller-selection)). A zero-price quote takes the free
   channel; a paid quote uses a reusable payment session.
3. Before a request leaves, the buyer replaces the local home folder, the user
   name inside paths and an identifying host name with generic ones, and
   restores them in the answer and its tool calls for the local client. It also
   hides the keys it recognizes and the values in `hidden-values.txt`, and
   restores them only in answer text outside links and in the content of
   file-writing tools and commands
   ([ADR 0101](adr/0101-hide-recognized-keys.md)).
4. The seller admits the request, generates within the permit and measures what
   it delivered ([Seller execution policies](#seller-execution-policies)).
5. The buyer recounts usage for models with a pinned tokenizer. For other models
   it refuses a declared input count above a byte-based bound before approving a
   charge, and checks the input count against the text that was sent and the
   output count against the delivered text; a count above the most tokens that
   text can credibly hold is paid and recorded as overbilled. The buyer then
   prefers other sellers, and the third one in 24 hours, without counting a
   small excess in the input, stops that seller for paid requests for an hour
   ([limitations](limitations.md)).
6. Both sides write signed receipts locally; release builds upload them to the
   metrics collector ([receipts.md](receipts.md)).

## Seller execution policies

The free and paid channel adapters keep their own parsers, peer checks, signing
domains, response shapes and error codes. Both run through the SDK-free
`ExecutionPolicy` port and the lifecycle in `inference/src/execution.ts`: admit,
generate within the permit, measure delivered output, finish once and release
the generation slot.

- `policy-free.ts` applies replay protection, concurrency and token caps.
- Reusable payment sessions apply their own policy around the same lifecycle
  ([below](#reusable-payment-session-composition)).

Releasing capacity never clears a financial obligation, and cancelling a prompt
does not cancel financial completion.

Every policy emits through the same optional `TelemetrySink`. A `CHARGED`
observation uses a confirmed settlement's amounts, never a pending claim. A
later background retry or restart recovery does not add a request-path event, so
observations are not a financial ledger. No content or authorization payload
reaches telemetry ([telemetry.md](telemetry.md)).

## Seller selection

`@gyblos/core/seller-selection` owns the buyer's choice of sellers
(`selectSellers`). It is a pure function. The caller passes v2 catalogs,
presence and withdrawals, a checkability badge per seller, local per-seller
stats, `now`, a random source and optionally its own policy (default
`SELLER_SELECTION_POLICY`). Before calling, the caller verifies each catalog
with `verifyPublicV2`, and each presence and withdrawal against that exact
catalog, which binds their `catalogDigest`. Selection compares only owner,
NodeId, sequence and lifetimes; any later withdrawal excludes the seller.

Selection applies hard filters (exact model, reasoning level, badge, data
policy, ceilings, budget, fresh presence, cooldown), then draws a few candidates
by weighted sampling:

- Cheaper is likelier but not certain. A free offer weighs twice the cheapest
  paid one, and an open payment channel looks cheaper.
- Local reputation (success rate, with latency and wait accuracy shrunk toward
  neutral while samples are few) scales the weight within bounds, so repeated
  failures outweigh a low price.
- Each owner contributes at most one NodeId. One slot goes to a seller with no
  local history; a competitive previous seller keeps the first slot.
- Lower reasoning levels of the same model are used closest first, after every
  exact-level candidate, and the answer reports the level used
  ([ADR 0059](adr/0059-reasoning-levels-from-agents.md)). The offer race never
  accepts a downgrade while an exact candidate's offer is pending or available.
- A pinned seller skips sampling, never the filters. A pinned seller in cooldown
  is refused with its cooldown end.
- The buyer repeats a selection that nobody could win once per question, without
  the cooldowns that are older than the question and waiting for connections
  that are still closing ([ADR 0072](adr/0072-ask-resting-sellers-last.md)).

The buyer package composes it: `packages/buyer/src/selection*.ts` builds the
inputs and persists stats, and `offer-race.ts` asks the candidates for live
offers. The operator view is in
[payment-sessions.md](payment-sessions.md#buyer-routing).

## Reusable payment session composition

A reusable payment session is one capped, buyer-authorized deposit that pays for
many requests through post-usage cumulative signatures, with autonomous seller
finalization. The seller composes it at startup when paid selling is configured
(`packages/node/src/seller.ts`); the buyer package activates its session manager
from explicit buyer policy (`packages/buyer/src/session-startup.ts`).

| Concern                         | Owner                                                                   |
| ------------------------------- | ----------------------------------------------------------------------- |
| Payment port                    | `@gyblos/protocol/payment-session`                                      |
| Channel wire, parsing, digests  | `@gyblos/protocol` batch channel and session blocks                     |
| Peer I/O and admission          | `transport-iroh` batch I/O over Iroh or `transport-https` peers         |
| Financial session               | `@gyblos/payments-upto/batch-session`                                   |
| Recharge policy                 | `packages/buyer/src/channel-recharge.ts`                                |
| Metering policy                 | `@gyblos/core/session-input`                                            |
| Metering port and model pins    | `@gyblos/protocol/engine`, `models`                                     |
| Tokenizer preparation and cache | `@gyblos/buyer/session-meters`, with node artifacts and engine adapters |
| Composition and recounting      | `@gyblos/node/batch-session`, `batch-buyer`, `batch-seller`             |
| Execution and conversation      | `packages/inference` (engine, metering and observation ports injected)  |

Trusted hosts keep identity, signed quote and input verification, transport
authentication and the unresolved-payment barrier. Core owns pure metering
policy, protocol owns catalog pins and the synchronous meter port, and buyer
owns async tokenizer preparation and its per-profile cache; node and apps
compose those contracts instead of implementing a second policy. The buyer
independently recounts tool-aware results before approving accumulated usage.
Lifecycle, private persistence, defaults and failure exposure are in
[payment-sessions.md](payment-sessions.md).

## Receipts and identity

`@gyblos/node/receipts` owns local receipt orchestration and bounded
persistence. The protocol owns wire records, core owns receipt policy, and the
node owns signers, lifecycle and private files. The peer transports stay
storage-agnostic. The receipt uploader (`receipt-uploader*.ts`) sends a release
build's receipts to the metrics collector; an upload failure only delays the
upload and never blocks serving. Receipt failures and metadata calls never enter
inference failover. See [receipts.md](receipts.md).

`@gyblos/identity/resolution` owns pinned, bounded read-only account resolution
in the 8004 agent registry. `@gyblos/core/identity-policy` owns manual
precedence and scoped binding decisions without SDKs or I/O. The node's
`identity-state*` modules keep durable buyer metadata, and `identity-verifier`
composes registry reads with it. Opt-in buyer admission uses these APIs;
explicit manual trust remains available. See
[identity.md](identity.md#read-only-resolution-and-trust-policy).
`@gyblos/protocol/identity-claim` owns the node-signed GitHub account claim; the
discovery index checks its gist and publishes the result, and no trust policy
reads it ([identity.md](identity.md#github-account-claim)).
`@gyblos/protocol/profile-claim` owns the node-signed, unverified seller display
name and its validation rule; the discovery index stores and lists it.

## Local data

The `packages/config/src/home*.ts` files own every local path as pure functions
of the environment or of a directory their caller passes. No other module builds
`.local/...` paths. `home.ts` holds the homes, the role directories and their
file names and the lab home; the other files hold one area each:

- `home-payments.ts`: receipts stay in the private per-role receipt directory.
  Each role has one bounded reusable channel journal in the private per-role
  payments directory with no prompts, answers or signing keys. A bounded scan
  cursor beside that journal holds only finalized channel-history checkpoints
  whose deltas were fully evaluated; it is auxiliary evidence, not a financial
  journal. The buyer keeps a buyer-wide budget catalog with a deterministic
  private slot per seller, and its legacy root files stay in place. The seller
  keeps a bounded financial directory, and its legacy journals remain at their
  original private path.
- `home-desktop.ts`: the wallet library is isolated from the node role homes and
  names identities by public base58 address. Desktop activity is private,
  descriptive history, separate from payment journals. Conversations live in the
  persistent desktop profile, outside disposable Chromium sessions. The chat
  payment permission file holds confirmed payment references, never wallet keys.
  The desktop and its managed buyer arbitrate one outstanding chat under a
  private process lock in the buyer's payments directory.
- `home-model-verifier.ts`: the model verifier's key and results, under
  `model-verifier/` in the product home.
- `home-seller-probe.ts`: the seller probe's own home and private question,
  under `seller-probe/` in the product home.

```text
$GYBLOS_HOME (default .local/gyblos from a checkout, ~/.gyblos for the packaged
              release, /data in the Docker image)
  seller.env, service.log
                           the seller service's private environment and log
  buyer/     role.json, node.key, config.toml, api-keys.json, hidden-values.txt,
             journals, locks, status, telemetry/, diagnostics/, receipts/,
             payments/, measurements
  seller/    role.json, node.key, owner key (a paid seller also has payment
             keys), payments/ (channel journal and lock), status, receipts/, public
             sequence
  artifacts/ tokenizer/ (public, hash-pinned; Qwen3 legacy root and profile
             subdirectories), ollama-models/ (lab cache)
$GYBLOS_LAB_HOME (default .local/lab)
  identity/ and temporary lab data
```

Payment adapters receive journal and lock paths from their callers, which take
them from this layout. The lab shares `artifacts/` as a public cache and never
reads or writes a role directory. The node refuses to start when a legacy path
exists and the new home is missing; see
[running-a-node.md](running-a-node.md#local-home).

Named values follow their readers. HTTP-over-Iroh framing limits and stream
deadlines are `transport-iroh` constants. Operator-tunable capacity, rate,
timeout and port values stay in `config` (`TRANSPORT_LIMITS`, `BUYER_LIMITS`,
`TRANSPORT_TIMEOUTS`, `PORTS`).
