# Metrics collector Worker

`apps/metrics-collector` (`@gyblos/metrics-collector`) is the metrics collector:
a Cloudflare Worker built with Hono and D1, deployed once per Solana network
([networks](#networks)): `https://collector.gyblos.com` for devnet and
`https://collector-mainnet.gyblos.com` for mainnet.

- **What it receives.** Release builds of the seller node, the buyer CLI and the
  desktop app upload their signed receipts and content-free telemetry
  observations, each in a signed
  [upload envelope](../packages/protocol/SPEC.md#receipt-upload-envelope-v1).
- **What stays private.** Raw receipts, observations and envelopes are never
  served.
- **What is public.** A scheduled run turns raw rows into
  [aggregates](#aggregates), and the [public stats API](#public-stats-api)
  serves aggregates only. A scheduled [chain index](#chain-index) reads the
  payment-channel program, the only source of settled amounts.

Every verification goes through `@gyblos/protocol`
(`verifyReceiptUploadEnvelope`) and `@gyblos/core/public-receipts`
(`classifyPublicReceipt`); the app keeps no copy of the signing or receipt
rules. The local receipt receiver for private testing is a different app
(`apps/receipt-collector`); see [receipts.md](receipts.md).

## Networks

Each deployment serves one Solana network, named by the `COLLECTOR_NETWORK`
Worker variable: `devnet` or `mainnet` (`SOLANA_NETWORKS` in `@gyblos/config`).
Without the variable the deployment serves devnet. The network picks its entry
of `COLLECTOR_CHAINS` in `apps/metrics-collector/src/constants.ts` (selected by
`src/network.ts`): the network's chain facts from `SOLANA_CHAINS` in
`@gyblos/config` (a test keeps them equal), namely the CAIP-2 id, the genesis
hash every RPC endpoint must answer, the public RPC, the USDC mint amounts
count, the channel program and the Gyblos fee treasury, plus the program's own
treasury. Any other value fails closed: every route answers
`503 COLLECTOR_UNAVAILABLE`, and the scheduled run does nothing else. The Worker
logs `COLLECTOR_NETWORK_INVALID` (never the value) when it sets up the app for
its first request and on each scheduled run.

| Deployment | Worker                     | D1 database                | Host                           |
| ---------- | -------------------------- | -------------------------- | ------------------------------ |
| devnet     | `gyblos-collector`         | `gyblos-collector`         | `collector.gyblos.com`         |
| mainnet    | `gyblos-collector-mainnet` | `gyblos-collector-mainnet` | `collector-mainnet.gyblos.com` |

The mainnet deployment is the `mainnet` environment of
`apps/metrics-collector/wrangler.jsonc` (`wrangler deploy --env mainnet`). Both
deployments run the same code and the same migrations, each in its own database,
with their own rate limiters, secrets and Cron Trigger. Raw rows and aggregates
of one network are never in the other's database, so the stats API of each host
answers for its network only: an upload with a paid receipt priced in another
network or asset than the deployment's CAIP-2 id and USDC mint is refused with
`UPLOAD_POLICY`, and the chain index reads the deployment's network only.

## Endpoints

| Route                                 | Purpose                                                                                |
| ------------------------------------- | -------------------------------------------------------------------------------------- |
| `POST /v1/receipts`                   | Upload one signed envelope of 1 to 50 receipts.                                        |
| `POST /v1/observations`               | Upload one signed envelope of 1 to 200 content-free telemetry events.                  |
| `GET /v1/health` or `HEAD /v1/health` | Both return `Gyblos-Receipt-Version: 3` when ready. GET also returns `{ "ok": true }`. |
| `GET /v1/stats/network`               | Network totals per UTC day, or per hour-grid [window](#time-windows).                  |
| `GET /v1/stats/models`                | Totals per model over a day range or a time window.                                    |
| `GET /v1/stats/sellers/:nodeId`       | One seller's totals per day or window bucket, and per model.                           |
| `GET /v1/stats/chain`                 | Program activity per UTC day, or Gyblos activity per window bucket.                    |
| `GET /v1/stats/chain/txs`             | Gyblos channel instructions, newest first ([list](#chain-transactions)).               |
| `GET /v1/stats/chain/channels`        | One payer's Gyblos channels, newest first ([list](#payer-channels)).                   |
| `GET /v1/admin/rpc-probe`             | Operator check of the chain RPC endpoints ([probe](#chain-index)).                     |

Every response carries `Cache-Control: no-store`, except a successful stats
answer, which is `public, max-age=300`. Every response also carries
`X-Robots-Tag: noindex` and `X-Content-Type-Options: nosniff`. There is no CORS:
nodes upload, and the explorer (`apps/explorer`) reads the stats API from its
server. The collector is HTTPS only: a non-`https` URL gets `400 HTTPS_REQUIRED`
for every method and path, before storage or any limiter. Anything else is
`404 NOT_FOUND`.

### `POST /v1/receipts`

Request: `Content-Type: application/json` and a body of at most 393216 bytes.
The body is one signed envelope:

```json
{
  "upload": {
    "version": 1,
    "uploaderNodeId": "<64 hex>",
    "role": "seller",
    "client": {
      "kind": "seller-node",
      "appVersion": "0.1.0-beta.11",
      "platform": "linux",
      "arch": "x64"
    },
    "sentAt": 1800000000000,
    "nonce": "<32 hex>",
    "items": [
      {
        "receipt": { "seller": { "record": {}, "signature": "<128 hex>" } },
        "storedAt": 1799999999000,
        "startedAt": null,
        "offer": null
      }
    ]
  },
  "signature": "<128 hex>"
}
```

The full field rules are in the protocol SPEC. In short:

- The uploader is each receipt's seller (seller role) or buyer (buyer role).
- `startedAt` and `offer` are buyer-only, and `offer` is allowed only on paid
  receipts.

Success, `200`:

```json
{ "receivedAt": 1800000000123, "accepted": 1 }
```

The response says only how many receipts were accepted, so an uploader cannot
learn whether the other side has reported. Accepted does not mean counted:
conflicts are kept as evidence and excluded from totals (see
[receipts.md](receipts.md)).

Errors are `{ "error": "<CODE>" }` with a static code; input is never echoed.

| Status | Code                       | When                                                                                                                                                        |
| ------ | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | `HTTPS_REQUIRED`           | The URL is not `https`.                                                                                                                                     |
| 400    | `INVALID_UPLOAD`           | Not JSON content, invalid UTF-8 or JSON, nesting deeper than 32, a malformed envelope, or an implausible receipt (see [Order of checks](#order-of-checks)). |
| 400    | `UNSUPPORTED_VERSION`      | An unknown envelope or receipt version.                                                                                                                     |
| 400    | `INVALID_SIGNATURE`        | The envelope signature or a receipt's node signature does not verify.                                                                                       |
| 400    | `UPLOAD_POLICY`            | The uploader is not party to a receipt, an offer is below the signed amount, or a paid receipt is priced in another network or asset than the deployment's. |
| 400    | `INCONSISTENT_DISPUTE`     | A buyer's disputed fields contradict its own observations.                                                                                                  |
| 404    | `NOT_FOUND`                | Unknown route.                                                                                                                                              |
| 409    | `STALE_UPLOAD`             | `sentAt` is more than 10 minutes from the collector's clock. The body adds `serverTime`.                                                                    |
| 409    | `REPLAYED_UPLOAD`          | This uploader already used this nonce. Nothing is stored.                                                                                                   |
| 413    | `PAYLOAD_TOO_LARGE`        | The body is over 393216 bytes. It is refused before being buffered.                                                                                         |
| 429    | `RATE_LIMITED`             | An address, uploader or shared write limit was reached. Carries `Retry-After: 60`.                                                                          |
| 500    | `COLLECTOR_INTERNAL_ERROR` | An unexpected failure. Nothing about the request is logged or returned.                                                                                     |
| 503    | `COLLECTOR_UNAVAILABLE`    | Storage or a rate limiter is missing (fail closed).                                                                                                         |

**Clock correction.** On `STALE_UPLOAD` the client sets its offset to
`serverTime - its own now`. It then signs a new envelope with a fresh nonce and
the corrected `sentAt`. A node with a wrong clock still gets its data in, and
the skew is stored.

### `POST /v1/observations`

The same headers, body cap, admission, clock window, replay protection and
errors as `POST /v1/receipts`. The body is a signed
[observation upload envelope](../packages/protocol/src/observation-upload.ts):
the same uploader fields, with `events` in place of `items`, under its own
signing domain `gyblos/observation-upload/v1\n`. Re-sent events are stored once,
keyed by uploader and the exact record, and each event's `at` must fall within
the 30 days before `sentAt`.

Each event must be exactly core's validated telemetry projection
(`toTelemetryRecord`). The kinds are request received, first token, completed,
failed, charged, refused and unserved. Each is checked as follows:

- **Undeclared fields:** an event with any undeclared field (for example a
  prompt) is refused with `INVALID_UPLOAD`. It is never silently dropped,
  because the signed envelope is stored verbatim.
- **Ownership:** each event must be the uploader's own, in its role: a buyer's
  `buyerNodeId`, or a seller's `sellerNodeId`. Otherwise it is `UPLOAD_POLICY`.
- **Receipts:** receipt events are refused with `UPLOAD_POLICY`; receipts go to
  `/v1/receipts`.

Success is `{ "receivedAt": …, "accepted": n }`. One upload is one envelope
insert plus chunked observation inserts in one transaction (1 + ⌈200/10⌉
statements at most).

These events carry what receipts cannot:

- unserved demand and refusals before a seller is chosen;
- connection failures;
- the latency the buyer experienced;
- the seller's route;
- the time each request started (`at` on the request's events, joined by
  `requestId`).

### Seller probe

Gyblos runs its own buyer that asks free offers one short question per seller
and model ([ADR 0041](adr/0041-seller-probe.md),
[seller-probe.md](seller-probe.md)). The collector keeps its figures apart from
real use. Which NodeIds probe is read from the Worker secret
`COLLECTOR_SELLER_PROBE_NODE_IDS`: comma-separated lowercase hex NodeIds, set by
the operator and never committed with real values. Entries that are not NodeIds
are ignored and logged `COLLECTOR_SELLER_PROBES_INVALID`; without the secret no
NodeId probes. At ingest:

- A buyer observation upload signed by a configured NodeId is stored in
  `collector_probe_observations` instead of `collector_observations`.
- Any other event naming a configured NodeId as `buyerNodeId` (the seller's own
  events for a probe request) is dropped.
- A receipt item whose buyer is a configured NodeId is dropped from seller and
  buyer uploads alike: no receipt, report, conflict or history row.

The envelope is stored verbatim like any other, and the answer is the one any
buyer gets (`accepted` counts every event or item), so the answer does not tell
an uploader whether a NodeId is configured. The collector as a whole does not
hide it: a seller that signs a receipt naming a NodeId it suspects and watches
its own public counts, or times the answer, can confirm that guess. Only the
envelope signature decides: data counts as probe data only when it is signed by
a configured NodeId, and a real buyer is never relabeled unless the operator
lists its NodeId. Changing the list never moves stored rows. The probe identity
is rotated weekly: the new NodeId is added, and the retired one stays configured
for at least 31 days (an event's `at` may be up to 30 days before `sentAt`), so
its late uploads never count as real use.

## Uploader (nodes)

`@gyblos/node/receipt-uploader` sends a role's pending receipts and buffered
observations. The seller daemon and the shared buyer (CLI and desktop app) start
it next to their receipt runtime. The receipt store never evicts a receipt
before it is uploaded.

**When it uploads:**

- Every release build uploads to its network's collector, `COLLECTOR_URLS` in
  `@gyblos/config/collector`: `https://collector.gyblos.com/v1` for devnet and
  `https://collector-mainnet.gyblos.com/v1` for mainnet. Each role passes the
  CAIP-2 network it is configured for (the buyer's comes from its selection
  config), and `uploadNetwork` in
  `packages/node/src/receipt-uploader-startup.ts` maps it; a network that is not
  a known Solana network uploads nothing, unless `GYBLOS_COLLECTOR_URL` is set.
  That covers CLI builds with `GYBLOS_VERSION` and the packaged desktop app,
  which passes its version to the buyer it runs.
- Receipts have no opt-out.
- Observations are on by default. Set `GYBLOS_OBSERVATIONS=off` to stop sending
  them; the packaged desktop app passes this setting to its buyer.
- A build without a version uploads only when `GYBLOS_COLLECTOR_URL` is set, so
  tests and development never use the network.
- `GYBLOS_COLLECTOR_URL` must be `https`, or `http` on a loopback host, with no
  credentials, query or fragment. Any other value turns uploading off.

**What leaves the machine:**

- Each signed receipt: both NodeIds, the seller's owner wallet, the model and
  its settings, the engine kind, token counts, sizes, timings, outcome and price
  fields. [Negotiated receipts](receipts.md) can include the cache read count
  and, on paid requests, the quoted read rate. A paid receipt also names its
  payment channel: `channelId`, `payer`, `baseAtomic`, `cumulativeAtomic` and
  `protocolFeeBps`.
- Each observation: the validated telemetry record described in
  [telemetry.md](telemetry.md#events) (request id, NodeIds, model, timings,
  token counts, outcome and route; never content).
- Envelope metadata: the uploader's role, client kind (`seller-node`,
  `buyer-cli`, `buyer-desktop`), release version, platform and architecture, and
  the uploader's own store time.
- The collector also sees the uploader's IP address on the connection. It uses
  the address for rate limits and never stores it. Workers Logs keeps, for 7
  days, the lines the collector writes on its scheduled runs (problem codes and
  the per-run `COLLECTOR_CHAIN_INDEX_RUN` counts) and possibly uncaught
  exceptions. Invocation logs, which hold request metadata, and traces are off.
- Prompts, responses, keys and endpoint addresses are never sent.

**Receipts:**

- Upload every minute and immediately after a full batch. A batch holds up to 50
  receipts or 32 when the pending page includes a split receipt. Each
  [split receipt](receipts.md#concurrent-block-receipts) remains one request
  under the existing seller, buyer and request ID key. Its signed `amountAtomic`
  and `feeAtomic` already exclude charges for other requests. Apply the same
  bilateral and chain eligibility checks as for v2.
- Before uploading a page containing v3, the node checks `HEAD /v1/health`
  without redirects. Only a successful response with `Gyblos-Receipt-Version: 3`
  enables split uploads. Otherwise it leaves those entries pending and can
  continue sending v1 and v2. The probe carries no receipt content. Upgrade all
  collector instances and private readers before rolling out nodes that create
  split receipts. Use the existing D1 table and
  [verify readiness](receipts.md#rolling-out-split-receipts) through the same
  proxy as the uploader.
- Only a `200` carrying the collector's `receivedAt` and `accepted` equal to the
  batch size marks receipts uploaded. The acknowledgement uses the node's own
  clock. Redirects are refused.
- A network error, `5xx`, `429`, `413`, a non-stale `409`, or an unconfirmed
  `200` backs off from one minute, doubling up to one hour. The receipts stay
  pending.
- `STALE_UPLOAD` corrects the clock from `serverTime` and resends once.
- A batch refused as invalid is retried one receipt at a time. Receipts refused
  on their own are skipped for the life of the process, up to 200. If every
  receipt is refused, the envelope itself is the problem: the uploader backs off
  and marks nothing.
- The buyer's accepted offer facts are not sent (`offer` is `null`); the buyer's
  request start time arrives through observations.

**Observations:**

- Seller and buyer telemetry events go through an in-memory buffer of at most
  5,000 events. The buffer exists only when this process uploads, and doesn't
  depend on the local telemetry file setting.
- The uploader sends up to 200 events after each receipt batch. A failed send
  puts them back. A batch the collector refuses as invalid is dropped and
  counted, so it can't block later ones. A restart loses at most the buffered
  events.
- Observations are self-reported: a buyer can attach a refusal or failure to any
  seller, and node keys are free. Aggregates keep observations apart from
  receipt-backed figures and never count them against a seller without a
  confirming source.

**Effect on inference:** the uploader never blocks or retries inference.
`close()` aborts an upload in flight; anything not acknowledged stays pending.

## Aggregates

A Cron Trigger runs every 10 minutes (`*/10 * * * *`, `scheduled` in
`src/worker.ts`) and calls `runAggregation` (`src/aggregate.ts`). Migration
`0002_metrics_aggregates.sql` holds the tables.

**Which days.** One scan batch marks a UTC day dirty when a receipt changed
(`updated_at`), an observation arrived (`inserted_at`) or a conflict was stored
since the previous scan, minus a 15-minute overlap so an upload committed during
a scan is never missed. After a deploy with a new `AGGREGATES.formulaVersion`,
the scan also marks, once, every day aggregated with another version, so a
formula change recomputes history by itself. The cursor, with the last applied
formula version, is `collector_agg_state`. A run recomputes at most 31 dirty
days, newest first, so old days marked dirty can never starve today; the rest
wait for the next run.

**Closing days.** Data alone never marks a quiet day, so the scan also closes
the calendar: every UTC day from the capture start (the earlier of the first
`collector_first_seen` day and the first observation's day, both read through an
index) up to yesterday, within the last 92 days, that has no
`collector_agg_days` row computed after the day ended is marked dirty. A day
with no rows is therefore recomputed once after it ends and published as a final
zero, not left unknown. This costs two indexed reads per run, plus one read of
`collector_agg_days` once the capture start is before today, and adds a
statement to the scan batch only when some day is still open.

**Source time.** Every item falls on the day of its own source time: a receipt
on the day of the seller's signed `receivedAt`, an observation on the day of its
own `at` (except in the per-model observations, where it falls on its receipt's
day). Never on the collector's arrival time. Late data marks its day dirty again
and the day is recomputed with a new `aggregated_at`. Ingest bounds
(`receivedAt` within the 30 days before the upload, see
[Order of checks](#order-of-checks)) keep every day real and recent, so only the
last 30 days can still change; a raw time past year 9999 is skipped by the scan
rather than stopping it.

**One day, one transaction.** Each table is a `DELETE` of the day plus one
`INSERT … SELECT … GROUP BY` over that day's raw rows. The day leaves the dirty
set in the same batch, so readers see the old day or the new one, never a mix. A
day whose batch fails stays dirty for the next run and never blocks the others.
Each day's batch also writes its `collector_agg_days` row: `cutoff` (the run's
time: every raw row stored before it is counted) and `revision`, which grows by
one each time the day is recomputed, so the day's totals and its coverage always
change together. The receipt part of a run is four or five reads, one scan batch
of 9 statements (one more while some day is open, five more once after a formula
change) and 36 statements per day, whatever the day's row count (the chain part
follows with its own reads and batches); no statement binds more than a few
values, except the calendar's, one per open day (at most 92). Sums use SQLite
`total()`, which cannot overflow: they are exact while a day's total stays below
2^53 (about 9 billion USDC in atomic units) and approximate above. A failed
receipt scan (logged `COLLECTOR_AGGREGATION_FAILED scan`) leaves its marks for
the next run and never holds back the chain step; a run whose days fail logs
`COLLECTOR_AGGREGATION_FAILED` with the day names only. Every aggregate row
stores `formula_version` (`AGGREGATES.formulaVersion`) and `aggregated_at`;
`collector_agg_days` (migration `0008_day_coverage.sql`) stores its `cutoff` and
`revision` instead.

| Table                                    | One row per                                                    | Notes                                                                                                |
| ---------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `collector_agg_seller_daily`             | Seller × model × day × free/paid                               | Variant and quantization are `''` when none.                                                         |
| `collector_agg_seller_hourly`            | Seller × model × UTC hour × free/paid                          | Same columns; hour is epoch ms / 3600000.                                                            |
| `collector_agg_seller_speed_daily`       | Seller × model × day × variant × quantization × free/paid      | Decode speed histograms of streamed completed receipts; day ranges read it.                          |
| `collector_agg_seller_speed_hourly`      | Seller × model × UTC hour × variant × quantization × free/paid | Decode speed histograms of streamed completed receipts; windows read it; hour is epoch ms / 3600000. |
| `collector_agg_seller_first_text_daily`  | Seller × model × day × variant × quantization × free/paid      | Buyer end-to-end time to first text; summed from the day's hourly rows; day ranges read it.          |
| `collector_agg_seller_first_text_hourly` | Seller × model × UTC hour × variant × quantization × free/paid | Buyer end-to-end time to first text joined to its receipt; windows read it.                          |
| `collector_agg_seller_buyers_daily`      | Seller × day × free/paid                                       | Unique buyers; public only at 5 or more.                                                             |
| `collector_agg_network_daily`            | Day × free/paid                                                | Adds conflicts, active sellers, buyers and models served.                                            |
| `collector_agg_observed_daily`           | Day                                                            | Buyer-experienced latency and the seller's network route.                                            |
| `collector_agg_demand_daily`             | Day × requested model                                          | Unserved demand from buyer observations.                                                             |
| `collector_agg_model_observed_daily`     | Model × day × free/paid                                        | Buyer first token and engine speed, joined to receipts.                                              |
| `collector_first_seen`                   | Seller, free buyer, paid buyer or model                        | Earliest headline receipt; basis for new users and retention.                                        |

**Formulas (version 1).**

- **Requests:** the headline is `bilateral + seller-only`. `disputed` is counted
  apart and adds nothing else; conflicts (evidence against one side) are only
  counted, never added to any total.
- **Outcomes and success rate:** completed, failed and cancelled over headline
  receipts; success rate = completed / (completed + failed + cancelled). Every
  receipt already reached a seller; refusals and unserved demand are not here.
- **Tokens:** the seller-signed input, output and reasoning counts of headline
  receipts. Cached tokens are already included in input. The collector publishes
  no separate cache count or read rate. A receipt without a reasoning count adds
  to `reasoning_unknown`, never to zero.
- **Authorized usage:** the sum of `amountAtomic` and `feeAtomic` of paid
  receipts **both sides signed** (bilateral), in USDC atomic units, whose
  channel is backed on chain: the [chain index](#chain-index) holds the
  receipt's `channelId` as a Gyblos channel (`gyblos = 1`) with the same payer
  and mint (the receipt's asset) and a read deposit, and the bilateral receipts
  for that channel, payer and mint claim at most that deposit. Node keys are
  free, so two keys agreeing on a receipt proves nothing; any other paid receipt
  (an older v1 receipt, which names no channel, a channel the index does not
  hold, or one claimed past its deposit) counts as a request but adds no amount,
  and a seller-only paid receipt adds none either: only the seller signed it. A
  day is recomputed when a channel its receipts name is indexed or updated, or
  another receipt names the same channel. It is not revenue: settled USDC comes
  only from the chain index.
- **Buyers:** free buyers are distinct NodeIds; paid buyers are distinct wallets
  (`payer`, or the NodeId when a paid receipt names none). Free and paid are
  separate rows and are never added up.
- **Active sellers and models served:** distinct sellers and distinct
  `model/variant/quantization` with at least one completed headline receipt.
- **Latency:** fixed-bucket histograms (upper bounds 100, 200, 500, 1000, 2000,
  5000, 10000, 20000, 30000 and 60000 ms, plus one bucket above; a value equal
  to a bound falls in the next bucket), so hours, days, sellers and models can
  be summed; percentiles are never averaged. Seller first-token latency covers
  headline receipts; seller total latency covers completed ones.
  Buyer-experienced latency comes from the buyer's own `first_token` and
  `completed` observations and is kept apart.
- **Network route:** the seller's `completed` and `failed` observations by
  `path.route` groups Iroh direct, Iroh relay and unknown. HTTPS peer traffic
  uses `unknown` alongside absent or unrecognized paths. Its count cannot be
  inferred from the total. Per-transport connection attempts remain in
  [local buyer timing](request-timing.md).
- **Unserved demand:** from buyer observations, per requested model, in three
  disjoint counts: `unserved`, refused before a seller was chosen (except
  connect failures), and connect failures. A refusal by a chosen seller is not
  demand that no seller served.
- **First seen:** the earliest headline receipt time per seller, free buyer,
  paid buyer and model. Recomputing an earlier day can only move it earlier. A
  row is never removed: a buyer whose only receipt later turns disputed stays
  counted in `buyerTotals`, while that day's `buyers` drops it.

**What the numbers can and cannot prove.** Node keys are free. A seller-only
receipt needs only the seller's signature, and a "bilateral" one can come from
two keys of the same person, so request, token, buyer, seller and model counts
can be inflated with self-made keys (sybils). Observations are self-reported by
their uploader and never count against a seller without a confirming source.
Read every figure as what nodes reported and signed, not as proof of real use;
only chain settlement proves payment.

**Breakdowns** (migration `0005_breakdowns.sql`):

- `collector_agg_origin_daily`: headline requests per day, paid flag and the
  application of the buyer that reported them (`buyer-desktop`, `buyer-cli`), by
  outcome, with distinct buyers. The origin is the client of a buyer-role upload
  that carried the receipt; `unknown` when only the seller reported it (a buyer
  with uploads off, or one that never uploaded).
- `collector_agg_failures_daily`: failed, refused and unserved observations per
  day, by the side and application that reported them, event and reason, with
  events and distinct buyers. The reason is a failure's stop reason (for example
  `engine_timeout`), else its code (for example `FREE_EXECUTION_LIMIT_EXCEEDED`,
  the context limit, or `FREE_EXECUTION_CANCELLED`); a refusal's kind; `none`
  for unserved demand. Every value is a validated protocol enum.

Read them with care:

- A buyer and its seller each report a failure or refusal of the same request,
  so `buyer` and `seller` rows are two views of the same requests: never add
  them up.
- A receipt carried by uploads from both applications of one buyer key counts
  once, under the first client name in sort order (`buyer-cli`).
- Seller-side `buyers` counts the buyer NodeIds the seller itself reported: a
  claim, unlike buyer-side rows, where each buyer is a signing key.

`AGGREGATES.formulaVersion` 2 added them, so every day is recomputed once.

**Per-model observations** (migration `0007_model_observed.sql`):

- `collector_agg_model_observed_daily`: per model, day and paid flag, the
  buyer's first token and the engine's speed. Telemetry events do not say
  whether a request was free or paid, so each event is joined to its headline
  receipt (same request, seller and buyer); the receipt gives the paid flag, the
  model and the day (the seller's `receivedAt`). An event without such a receipt
  is not counted, so only a receipt's own buyer and seller add to it. Each
  receipt adds at most one sample of each kind (the lowest, if an event was
  uploaded more than once), so `samples` counts requests. A receipt day is
  recomputed when an observation of it arrives later.
- **Buyer first token:** buyer-role `first_token` events of streaming requests
  (a non-streaming completion also reports one, at its total time, and is left
  out). The buyer's clock starts at the attempt with the chosen seller: it
  includes the buyer's local payment and tokenizer startup, payment-session
  setup and channel opening, and the delivery of the first text, but not
  discovery or quotes. It therefore differs from the seller's first token in the
  receipt. Same latency buckets as above.
- **Engine speed:** seller-role `completed` events that carry the engine's own
  `generationMs` and output tokens: metered output tokens per second of
  generation, so prompt processing, network and queue time are left out. Only
  engines that report a generation time count (today Ollama's decode time).
  Buckets with upper bounds 1, 2, 5, 10, 20, 50, 100, 200, 500 and 1000 tokens
  per second, plus one bucket above. Higher is better, so the published median
  is the **lower** bound of its bucket: never more than was measured.
- Both are opt-in telemetry: samples come only from nodes that upload
  observations. With few samples a figure can describe very few buyers; it is
  not withheld.

`AGGREGATES.formulaVersion` 3 added them, so every day is recomputed once.

**Decode speed** (`AGGREGATES.formulaVersion` 7) comes only from the seller's
signed receipts. A completed answer that streamed, had a first token before its
end and produced more than one output token adds to two histograms per seller,
model, variant, quantization and paid flag, in a daily row (day ranges read it)
and an hourly row (windows read it): time per output token,
`(totalMs - firstTokenMs) / (outputTokens - 1)` on the seller's clock, bucketed
by `AGGREGATES.tpotBucketsMs` and published as the bucket's upper bound (never
less than was measured; `null` past the last bucket); and tokens per second,
`1000 × (outputTokens - 1) / (totalMs - firstTokenMs)`, bucketed by
`AGGREGATES.tokensPerSecondBuckets` and published as its lower bound. Its
percentile is the 5th (`p5Min`), not the 95th: 95% of answers ran at least that
fast, which is the slow tail in the same direction as the time per token.
Failed, non-streamed and single-token answers add nothing. Formula 7 added them,
so every day is recomputed once.

**End-to-end time to first text** (`AGGREGATES.formulaVersion` 8) comes from
buyer observations: buyer-role `completed` or `failed` events of streaming
requests that carry `firstTextMs`, joined to their headline receipt like the
per-model observations above (same request, seller and buyer, so only the
receipt's own buyer can add one, and a repeated event adds one sample, the
lowest). `firstTextMs` is measured by the buyer endpoint from receiving the HTTP
request to the first answer text, so it includes seller selection, quotes,
payment-session setup and channel opening, chain reads, dispatch and the
seller's own first token ([telemetry](telemetry.md)). It is grouped per seller,
model, variant, quantization and paid flag on the receipt's hour into
`collector_agg_seller_first_text_hourly`, then the day's hourly rows are summed
into `collector_agg_seller_first_text_daily`, with the latency buckets above. It
is the buyer's own measurement: the seller does not sign it, and a buyer can
report any value for its own requests. Formula 8 added it, so every day is
recomputed once.

**Probe figures** come from `collector_probe_observations` alone and are never
joined to receipts or added to any real-use figure. One sample is one probe
request (request, seller, model, variant and quantization): completed when it
has a `completed` event, failed when it has only a `failed` one; a request with
neither (a refusal, a lost upload) adds nothing. Its time to first text is the
lowest `firstTextMs` of its streaming `completed` or `failed` events. Its time
per output token and tokens per second use the decode formulas above with the
probe's own `first_token` and `completed` times and `usage.outputTokens`, so
they are measured by the buyer and include the network. They are grouped on the
hour of the request's last event into `collector_agg_probe_hourly`, and the
day's hourly rows are summed into `collector_agg_probe_daily`, with the same
buckets. A request whose first token and completion fall on different UTC days
counts on the later day without a decode sample. New probe observations mark
their day dirty like other observations.

The aggregates do not include a signed daily snapshot (Merkle root and inclusion
proofs) or online sellers from presence, which the
[discovery index](discovery-index.md#uptime) reports. Chain figures are in
[Chain aggregates](#chain-aggregates).

## Public stats API

`GET` only, aggregates only: never a receipt, a buyer identity or a raw
observation. The one list of single rows is
[chain transactions](#chain-transactions), which is public chain data. Query
parameters `from` and `to` are UTC days (`YYYY-MM-DD`); the range is inclusive
and at most 92 days long (for example 2026-08-17 to 2026-11-16). The default is
the 30 days up to today. For the complete published history, use `range=all`
with an optional inclusive `to`. The collector discovers the earliest available
day per resource, including the requested node on seller reads. All-time
responses include `range: "all"` and `historyAvailable`. When the resource has
no history through the cutoff, `historyAvailable` is false and `from` equals
`to`. Combining `range=all` with `from` or a future `to` is invalid. A
malformed, impossible, reversed or too long bounded range, or a NodeId that is
not 64 lowercase hex characters, answers `400 INVALID_QUERY`. Without a database
the stats routes answer `503 COLLECTOR_UNAVAILABLE`.

All-time answers accept optional pagination: `limit` (1 to 92 days per page) and
`before` (a UTC day cursor). The first page is the newest `limit` days up to
`to`; when older days remain, the answer carries `before` set to the first day
of the page, and the next page is the same query with `before` added — each page
holds the days strictly older than the cursor. Envelope fields (`from`, `to`,
`formulaVersion`, `aggregatedAt`, `completeThrough` and the buyer totals) always
describe the complete all-time range, never the page; only `days` is sliced.
Within a page, days are oldest-first as in the full answer, but pages themselves
run newest-first, so a reader rebuilds the full series by prepending each page
before concatenating. A malformed `limit` or `before` answers
`400 INVALID_QUERY`. Both parameters apply only to `range=all` day reads of
answers that carry `days` (network, sellers, chain); anywhere else they are
ignored. Without `limit` the answer is unpaginated, as before. Reads spend their
own per-address budget (`COLLECTOR_READ_LIMITER`, 120 per minute). A successful
answer is `Cache-Control: public, max-age=300` and the Worker keeps it in the
edge cache, keyed by URL, so repeated reads cost no database query; errors are
never cached.

The models answer is a leaderboard of the 100 most used models. An exact lookup
reads one identity beyond that cut: `model` (exact model id) with optional
`variant` and `quantization` (each exact, absent meaning none) keeps only rows
of that exact identity, capped or not. `variant` or `quantization` without
`model`, an empty or repeated value, answers `400 INVALID_QUERY`, as does a
value that is not a protocol identifier (at most 128 characters of ASCII
alphanumerics and `.`, `_`, `:`, `-` in slash-separated segments). The lookup is
a day-route exception: window queries (`start`/`end`) reject the extra
parameters. Exact reads share the leaderboard's per-address budget and edge
caching.

Every daily aggregate answer has `from`, `to`, `formulaVersion` (the version
every row in the answer was computed with, or `null` when there is no data or a
recompute after a formula change is under way) and `aggregatedAt` (when the
newest row in the answer was computed, or `null` without data).

The network answer also says how complete each day is, so a reader can tell a
real zero from a day not counted yet. Each day has `coverage`:

- `state`: `final` (recomputed after the UTC day ended; a later receipt can
  still raise its `revision`, which turns it `pending` until the next run),
  `partial` (today, counted so far), `pending` (marked for recomputation, today
  included while new rows wait for the next run, or past but not yet recomputed
  after it ended) or `unknown` (before the capture start, after today, or
  nothing captured yet);
- `cutoff` and `revision` of the last computation, `null` when the day was never
  computed.

The envelope adds `completeThrough`: the last day of a run of `final` days from
the start of the range (days before the capture start are skipped), or `null`
when the first counted day is not final; it speaks for the range only. Answers
are cached for 300 seconds, so a day can show its previous state for up to five
minutes, and a day that just ended reads `pending` until the next run (at most
10 minutes). Each day also has `demandModels` and `demandTotal`, the number of
models and the requests in `demand` before the cut to 20 models.

Totals come in a `free` and a `paid` section, each `null` when there is no data;
they are never summed. Each section has:

- `requests`: `headline`, `bilateral`, `sellerOnly`, `disputed`;
- `outcomes`: `completed`, `failed`, `cancelled`, and `successRate` (`null`
  without outcomes);
- `tokens`: `input`, `output`, `reasoning`, `reasoningUnknown`;
- `sellerLatency.firstToken` and `sellerLatency.total`: `samples`, `p50Ms`,
  `p95Ms` (the upper bound of the bucket holding the percentile; `null` when
  empty or above 60000 ms), `bucketsMs` and `counts`;
- free only: `backedByPayment: false`;
- paid only: `authorizedAtomic` and `feeAtomic` (bilateral receipts only), as
  decimal strings.

A breakdown row (`origins`, `failures`) with fewer than 5 distinct buyers is
withheld whole: its labels stay, and `buyers`, `requests`, `outcomes` and
`events` are `null`. Withholding hides the row, not necessarily its value: the
day's `free` and `paid` totals and `demand` are always published, so a single
withheld row can follow from them by subtraction (for example free requests
minus the visible origins).

Unique buyer counts (`buyers`) come with `withheld`: below 5 (zero included) the
count is `null` and `withheld` is `true`, per seller and for the network. Only
the count is withheld: a seller's day and model totals (requests, tokens,
authorized amounts) are published whatever its number of buyers, so on a day
with one buyer they describe that one pseudonymous buyer's use of that seller.

The network answer also has `buyerTotals`, distinct buyers from
`collector_first_seen` in a `free` section (NodeIds) and a `paid` section
(wallets, or the NodeId when a paid receipt names no wallet), never added
together. Each section has `allTime` (every buyer first seen before today, UTC,
whatever the range) and `newInRange` (buyers whose first headline receipt falls
on a day of the range before today), each a `buyers` count with `withheld` under
the same rule: below 5, zero included, the count is `null`. Today's new buyers
are left out until the UTC day ends, so repeated reads do not show when each new
buyer arrived. The counts are published, never the buyers, but they can be
subtracted: two ranges, or `allTime` and a range up to yesterday, give exact
counts below 5, down to the new buyers of a single day. Self-made keys (see
above) can also be used to cross the threshold of 5. `buyerTotals` is outside
the envelope: `aggregatedAt` and `formulaVersion` describe the days only, and an
answer whose days have no data can still carry `buyerTotals`.

| Route                           | Answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/stats/network`         | `days`: every day of the range with `free` and `paid` (plus `conflicts`, `activeSellers`, `modelsServed`, `buyers`, `withheld`); `observed` (`buyerLatency.firstToken`, `buyerLatency.total`, `routes.direct`, `routes.relay`, `routes.unknown`), `null` without observations that day; and `demand`: up to 20 models per day, largest first, each `modelId`, `unserved`, `refusedBeforeSelection`, `connectFailed`; `origins`: each `client`, `paid`, `requests`, `outcomes` (`completed`, `failed`, `cancelled`), `buyers`, `withheld`; and `failures`: each `side`, `client`, `event`, `reason`, `events`, `buyers`, `withheld`, most events first. Also `buyerTotals` with `free` and `paid`, each `allTime` and `newInRange` (`buyers`, `withheld`).                                                                                 |
| `GET /v1/stats/models`          | `models`: up to 100 models (model, variant and quantization) with the most completed requests, free and paid together, each with `free` and `paid` (plus `sellers`, and `observed`: `buyerFirstToken` as a latency, and `engineSpeed` with `samples`, `p50MinTokensPerSecond` (the lower bound of the median's bucket; `null` only without samples), `bucketsTokensPerSecond` and `counts`; `observed` is `null` without any observation joined to a receipt of that side, and either metric is empty, with `samples` 0, when only the other has data). Each side also has `decode`: `null` without a streamed completion of that side, else `samples`, `tpot` (`p50Ms` and `p95Ms`, upper bounds, with `bucketsMs` and `counts`) and `tokensPerSecond` (`p50Min` and `p5Min`, lower bounds, with `bucketsTokensPerSecond` and `counts`). |
| `GET /v1/stats/sellers/:nodeId` | `days`: every day of the range with `free` and `paid` plus `buyers` and `withheld`; `models`: up to 100 of the seller's models over the range, ordered as above, each side with `decode` as on the models route and `firstText`: the end-to-end time to first text as a latency (`samples`, `p50Ms`, `p95Ms`, `bucketsMs`, `counts`), `null` without one on that side; `probe`: the seller's [probe figures](#seller-probe) per model, apart from `models` and outside the envelope, ordered by model, variant and quantization, each with `modelId`, `variant`, `quantization`, `completed`, `failed`, `firstText` (`null` without a sample) and `decode` as above; with `range=all` it covers every probe day up to `to`, including days before the seller's first real use.                                                            |

Each daily stats request is one batch of reads over aggregate tables: eleven
statements for the network answer, six for the seller answer, three in one batch
for models, two for chain, whatever the range; the chain transaction list is one
statement per page. Histograms are summed and lists are capped in SQL. The one
read whose cost grows with history is the network answer's buyer totals: one
grouped count over every first-seen buyer row, whatever the range. The chain
answer's `payoutsReadTo` reads the followed channels, whatever the range.

### Time windows

The network, models, seller and chain routes also answer a time window on the
UTC hour grid: `?start=<ms>&end=<ms>&cuts=<ms>,<ms>,...`, with an optional
leading `range=all`. Every value is epoch milliseconds and a multiple of 3600000
(a whole UTC hour). `start` is inclusive and `end` exclusive. `end` may be the
end of the hour in progress (`end - 3600000 < now`), so "the last 24 hours" is
the 24 hours ending at the next full hour. `cuts` (omitted when there is one
bucket) splits the window into buckets, each `[previous cut, next cut)`. The
collector never knows a time zone: a reader sends its local midnights (or hours,
or weeks) as cuts, and a 23- or 25-hour day on a daylight-saving change needs
nothing special. A time zone whose offset is not a whole number of hours (+5:30,
+5:45) gets its days cut at the nearest hour of the grid it chooses. Values must
be strictly increasing (`start < cuts < end`), there are at most 100 buckets,
and without `range=all` the window is at most 92 days long. `range=all` lifts
that span limit and is echoed as `range: "all"`. The models route takes no
`cuts`. The query must be exactly in that order, with plain commas: a missing,
repeated, extra, padded, encoded or reordered parameter answers
`400 INVALID_QUERY` before any read, so equal windows share one edge-cache
entry.

A window answer publishes receipt totals only, summed from the hourly seller
aggregates (`collector_agg_seller_hourly`) that the 10-minute aggregation run
writes with the daily ones. Unique buyer counts, new buyers, sellers active,
models served, conflicts, observations, unserved demand, origins and failures
stay daily: they come only from the day routes, over whole UTC days, as above.
The one exception is the seller window's end-to-end time to first text
(`firstText`), summed from `collector_agg_seller_first_text_hourly`, which holds
buyer observations joined to receipts per hour. For network, models and seller
the envelope is `start`, `end`, `formulaVersion` and `aggregatedAt`, from the
rows as for days. A request to a day route that carries `start`, `end` or `cuts`
is read as a window, so a day range mixed with them answers `400 INVALID_QUERY`.

- network: `historyStart` and `buckets`, each `start`, `end`, `coverage` and the
  `free` and `paid` totals sections (`requests`, `outcomes`, `successRate`,
  `tokens`, `sellerLatency`, and `authorizedAtomic` and `feeAtomic` for paid),
  `null` without data.
- models: `models` over the whole window, capped and ordered as above, each side
  with its totals and `sellers` (distinct sellers with a receipt of the model in
  the window); no `observed`.
- seller: `nodeId`, `historyStart`, `buckets` (as for the network, for that
  seller), `models`, each side with `decode` and `firstText` as on the day
  route, and `probe` as on the day route, summed from
  `collector_agg_probe_hourly`.
- chain: `network`, `programId`, `mint`, `index` and `buckets`, each `start`,
  `end` and `gyblosClaimed`, read from the chain index tables, which are public
  chain data, from `historyFloorMs` at the earliest. Its envelope differs: the
  rows are computed for the request, so `formulaVersion` is the current formula
  and `aggregatedAt` the time the answer was computed. Program-wide transaction
  counts exist only per UTC day (from the signature list), so window buckets
  have no `program`. When `index.updatedAt` ([chain stats](#chain-stats)) is
  before a bucket's `end`, the chain was not read to the end of that bucket yet.

Each network and seller bucket has `coverage`, from the aggregation state of the
UTC days it overlaps:

- `unknown`: it ends at or before the capture start (or nothing was captured);
- `pending`: one of its days from the capture start on is marked for
  recomputation, or was last counted before the earlier of the bucket's end and
  that day's end, when that moment has passed (an in-progress bucket over a past
  day not yet counted to its end is pending too);
- `partial`: otherwise, a bucket that includes the hour in progress;
- `final`: otherwise. A day the last scan left unmarked counts as counted
  through that scan.

`historyStart` is the capture start: the start, in epoch milliseconds, of the
first UTC day with a headline receipt or an observation anywhere on the network,
or `null` when nothing was captured, the same start the day routes use. The
seller route returns the same network-wide value, not the seller's first
activity. Coverage covers the days from it on, so a bucket that begins before it
can still read `final`; a reader that compares a window with an earlier one (a
previous 24 hours, a previous week) treats a baseline that begins before
`historyStart` as incomplete. Receipts disputed before the first headline
receipt do not move it: those days read `unknown` on both the day and window
routes, with only `requests.disputed` set.

A window aligned to UTC days answers the same totals as the day routes for those
days. Hourly totals, including the hour in progress, are updated at every
aggregation run (at most 10 minutes late) and cached for 300 seconds. In a quiet
hour a request count of one shows the token total and latency of a single
request, and the seller route shows it for one seller, as a quiet day already
does at day resolution.

Each window answer is one round trip: a batch of six statements for the network
(the bucketed totals and five coverage reads), ten for the seller and five for
chain, and two statements for models, totals and decode speed. Bucket bounds are
written into the SQL as validated integers, so a window binds at most a few
parameters. Network and model reads follow the hourly table's primary key, which
starts with the hour, and seller reads its `(seller_node_id, hour)` index, so a
read starts at the first stored hour of the window; its cost grows with the
hourly rows inside it (for `range=all`, the whole hourly history from the first
captured hour, one row per seller, model, variant, quantization, side and hour),
not with the number of buckets. Coverage is evaluated per bucket from the
capture start, never from an earlier `start`.

### Chain stats

`GET /v1/stats/chain` takes the same range and envelope, plus `network` (the
CAIP-2 id of the deployment's network), `programId`, `mint` (that network's
USDC) and `index`. The index reports its configured history start
(`historyFloorMs`, epoch milliseconds), whether it finished reading back to that
start (`backfillDone`), and when the chain was last read (`updatedAt`): the
scheduled time of the last run that stored part of the program's signature list
or found nothing new in it, so it keeps moving on a quiet chain. After the first
run, a run that is skipped, or whose list read fails or gets no calls before
storing anything, leaves it alone. The index is `null` before its first run.
Until `backfillDone`, older days may still be missing.

A recent `updatedAt` does not mean that everything before it is already in the
answer:

- a transaction not finalized yet when the run read the list, and the rest of a
  burst too large for one run, come with later runs;
- `days` comes from the aggregates, and each scheduled run aggregates before it
  reads the chain, so what a run stores reaches `days` with the next run (the
  window form reads the index tables and does not wait);
- the settlements and payouts of a followed channel are read when the channel is
  polled, at most every 30 minutes and later when many channels wait
  ([chain index](#chain-index)), so they can reach `gyblosClaimed` after
  `updatedAt` has passed them. `payoutsReadTo` (epoch milliseconds) says up to
  when they are read: the oldest complete poll among the followed USDC channels
  that can still pay, or the open of one without any, and never after the last
  run that read all the new signatures of the program's list. A poll or a list
  read that stops half way does not move it. It is `null` when no known channel
  can still pay and while `backfillDone` is false. A channel whose account is
  distributed or closed counts until the payout that follows its seal is
  indexed, and one dropped for flooding its list never counts. It describes the
  index tables, so what it covers reaches `days` with the next run.

`days` lists every day of the range with `program` and `gyblosClaimed`, each
`null` without activity that day:

- `program` (anyone's traffic, from the signature list only): `transactions`
  (successful and failed) and `failed`;
- `gyblosClaimed` (read in full): `transactions`, `channels`, `payers`,
  `payees`, `undecodable`; `instructions`: `open`, `settle`, `topUp`,
  `settleAndSeal`, `requestClose`, `seal`, `distribute`, `reclaim`; and `usdc`:
  `depositedAtomic`, `settledAtomic`, `gyblosFeesAtomic`,
  `programTreasuryAtomic`, `refundedAtomic`, `paidOutAtomic`, as decimal
  strings.

This is the only source of settled USDC and fees: a paid receipt's
`authorizedAtomic` is usage both sides signed for, not payment. `gyblosClaimed`
is a self-declared label ([chain index](#chain-index)); wallets are public on
chain, so payer and payee counts are not withheld.

### Chain transactions

`GET /v1/stats/chain/txs` lists the decoded instructions of Gyblos channels
(`gyblos = 1` in `collector_chain_channels`: the open carries a Gyblos memo, or
a distribute the index read pays the Gyblos treasury; see
[Gyblos traffic is a claim](#chain-index)), newest first by slot, then
signature, then instruction index. It reads the chain index tables only, never
writes, and takes no day range, only an optional `start`. It first selects the
page's rows, then computes amounts for those rows only, reading settle history
only for channels with a settle on the page and only up to the page's newest
slot. Query parameters, each at most once and in this order:

- `before`: the `next` cursor of the previous page,
  `<slot>-<signature>-<instructionIndex>`;
- `limit`: rows per page, 1 to 50; omit it for the default of 25;
- `recipient`: a Solana address (canonical base58 of 32 bytes); only the rows of
  channels whose first split recipient as opened (`recipients[0]`, the seller's
  payout address for Gyblos sessions) is that owner. Channels whose open was not
  read never match. The filter goes into the page's row selection, so the page
  uses one read-only statement in cursor mode. It has no index of its own: it
  reads Gyblos instructions newest first until the page is full, so a rare
  recipient costs a scan of the history, which grows with it as the unfiltered
  page's does.
- `channel`: a Solana address in the same form; only the rows of that payment
  channel. It reads that channel's instructions through their index. A valid
  address the list does not hold, a channel that is not Gyblos included, answers
  an empty page.
- `kind`: one group of instruction kinds (`CHAIN_TX_KIND_GROUPS` in
  `src/stats-chain-txs-constants.ts`): `deposit` (`open`, `top_up`), `settled`
  (`settle`, `settle_and_seal`), `payout` (`distribute`) or `reclaim`
  (`reclaim`). `request_close` and `seal` belong to no group. It has no index of
  its own: like `recipient`, it reads newest first until the page is full, and
  its condition is written so that SQLite keeps that order instead of scanning
  every instruction.
- `start`: Unix milliseconds on a whole UTC hour, in the same form as the
  `start` of a [stats window](#time-windows); only instructions whose block time
  is at or after it. A row without a block time is left out whenever `start` is
  given, `start=0` included. A `start` later than every row answers an empty
  page. It needs no index of its own: the count reads the block time index from
  `start` on, and the page reads newest first until it is full, so a page that
  the range cannot fill reads the rest of the history.
- `page`: a one-based page number from 1 to 999999, mutually exclusive with
  `before`. The answer adds `total` (instructions that match every filter) and
  `page` (the page returned). An empty feed or a page beyond the end returns
  page 1. The count and the page come from one database snapshot. SQL applies
  the offset before calculating amounts, so only the selected page and its one
  lookahead row require amount calculations.

`recipient`, `channel`, `kind` and `start` combine with each other, with the
cursor and with numbered pages, and publish nothing the unfiltered list does
not. `channel`, `kind` and `start` only choose rows: each row keeps the
`amountAtomic`, `split` and `batched` it has without them.

Numbers are canonical (`0` or no leading zero). Any other parameter (an unnamed
one included), a repeated one, another order, `limit=25` (the default is sent by
omitting it), a percent-encoded character, a `limit` outside 1 to 50, a
malformed cursor, a `recipient` or `channel` that is not a canonical 32-byte
base58 address, a `kind` outside the groups above or a `start` that is not a
canonical whole hour answers `400 INVALID_QUERY`, so each page has one cache
key. Caching, the read budget and `503 COLLECTOR_UNAVAILABLE` are as for the
other stats routes. The answer:

```json
{
  "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
  "programId": "CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX",
  "mint": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  "treasury": "4Ui1dfvqbFx9CtjXNcKajHdr7aKT1nbYRiYjB1s7umNy",
  "transactions": [
    {
      "signature": "<base58>",
      "instructionIndex": 1,
      "slot": 431000000,
      "blockTime": 1800000000000,
      "kind": "distribute",
      "channel": "<address>",
      "payee": "<address>",
      "recipients": ["<address>", "<address>"],
      "amountAtomic": "213",
      "split": {
        "paidOut": "213",
        "gyblosFees": "9",
        "programTreasury": "3",
        "refunded": "999775",
        "channels": 1,
        "unclassified": "0"
      },
      "batched": false
    }
  ],
  "next": "431000000-<signature>-1"
}
```

`treasury` is the Gyblos fee treasury. `next` is `null` on the last page.
`blockTime` is in milliseconds, or `null` when the RPC gave none. `kind` is one
of `open`, `settle`, `top_up`, `settle_and_seal`, `request_close`, `seal`,
`distribute`, `reclaim`. `payee` is the channel's payee as opened (the seller's
fee payer, not a recipient of money) and `recipients` the owners of its split
recipients as opened, in order (for Gyblos sessions the seller's payout address,
then the fee treasury); `payee` is `null` and `recipients` empty when the open
was not read. `amountAtomic` is the network's USDC as a decimal string:

- `open` and `top_up`: the deposit added;
- `settle` and `settle_and_seal`: the voucher's cumulative amount above the
  highest one the channel settled before it, both capped at the channel's
  deposits, in the daily aggregate's order (slot, capped cumulative, signature,
  instruction index), so the rows of a day add up to its `settledAtomic`; `0`
  when it adds nothing;
- `distribute`: `split.paidOut`, what the seller side received;
- `reclaim`: `split.refunded`, what went back to the payer.

Contract change (2026-11-23): before this date a `distribute` or `reclaim`
`amountAtomic` was all the USDC that left the channel's vault in that
transaction (seller share, fees and refund together). It is now the part named
above; the whole outflow is the sum of the `split` parts. A client that summed
`amountAtomic` as withdrawals must sum the split instead.

The mint of a row is the channel's mint, or the instruction's own mint when the
channel's open was never read (its mint is not recorded).

`split` is set only on the transaction's first `distribute` or `reclaim`
instruction in the network's USDC, and `null` on every other row. With
`recipient`, it is set on the transaction's first such instruction among the
channels that match the filter, still with the whole transaction's values, so a
seller's payout keeps its breakdown when another channel's instruction comes
first. It classifies the transaction's positive USDC changes exactly as the
daily aggregate's payout totals do (the two share the same SQL): `gyblosFees`
(the Gyblos fee treasury), `programTreasury` (the program's own treasury:
rounding remainders, or a recipient's share the program could not deliver; not a
Gyblos fee), `refunded` (a payer of a channel the transaction names, or the
payer a `distribute` or `reclaim` names itself) and `paidOut` (that channel's
payee or a distribute recipient), as decimal strings; `channels`, how many USDC
channels the transaction pays (with more than one, the split is the
transaction's total, not one channel's); and `unclassified`, the USDC that left
the channels' vaults to no party the transaction names. The aggregate accepts
such a remainder (it only refuses parts that exceed the outflow), so the list
shows it instead of hiding it; it is `0` when every unit is accounted for. Like
the aggregate, a transaction whose parts exceed what left its channels' vaults
(a transfer bundled with the payout), or that also pays a channel that is not
Gyblos, gets no split.

`batched` is `true` on a USDC `distribute` or `reclaim` that is not its
transaction's first such instruction (with `recipient`, the first among the
matching channels): that transaction's split and amount are on its first paying
row (a total over its channels, which may be another seller's channel), so this
row has neither. It is `false` on every other row.

The splits of a day's rows add up to that day's `gyblosFeesAtomic`,
`programTreasuryAtomic`, `refundedAtomic` and `paidOutAtomic`, except that a
transaction without a block time is listed but belongs to no day.

`amountAtomic` is `null` when:

- the row's mint is not the network's USDC, or is unknown because neither the
  channel's open nor the instruction recorded one;
- the kind is `request_close` or `seal`;
- a settle carries no voucher, or its transaction has no block time;
- a `distribute` or `reclaim` has no `split`: it is not the transaction's first
  USDC paying instruction, the transaction moved no USDC to anyone, its parts
  exceed the vault outflow, or it also pays a channel that is not Gyblos.

The explorer shows no amount on a `distribute` or `reclaim` row of an answer
without the `split` field (a collector older than this rule), since that amount
was the whole vault outflow, refunds included, not what the seller received.

The list is as complete as the chain index: channels it never read, and history
before its floor, are missing.

### Payer channels

`GET /v1/stats/chain/channels?payer=<address>` lists the Gyblos USDC channels a
wallet opened as payer (`gyblos = 1`, the payer and the network's USDC mint as
recorded from the open in `collector_chain_channels`), newest open first, then
by channel address. It reads the chain index tables only and never writes: one
count and one page, the page selected through the payer index before any amount
is computed. Query parameters, each at most once and in this order:

- `payer`: a Solana address (canonical base58 of 32 bytes), required;
- `limit`: channels per page, 1 to 50; omit it for the default of 25;
- `page`: a one-based page number from 1 to 999999; omit it for page 1. A page
  beyond the end answers an empty list.

Any other parameter, a repeated one, another order, `limit=25`, a
percent-encoded character or an invalid value answers `400 INVALID_QUERY`.
Caching, the read budget and `503 COLLECTOR_UNAVAILABLE` are as for the other
stats routes. The answer:

```json
{
  "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
  "programId": "CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX",
  "mint": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  "payer": "<address>",
  "total": 1,
  "page": 1,
  "channels": [
    {
      "channel": "<address>",
      "payee": "<address>",
      "recipients": ["<address>", "<address>"],
      "openedAt": 1800000000000,
      "state": "closed",
      "depositAtomic": "1000000",
      "spentAtomic": "213",
      "refundAtomic": "999787",
      "closedAt": 1800000600000,
      "closeKind": "settle_and_seal",
      "closeSignature": "<base58>"
    }
  ]
}
```

`depositAtomic` sums the channel's `open` and `top_up` amounts. `spentAtomic` is
the highest voucher amount a `settle` or `settle_and_seal` recorded, capped at
the deposit, or `0`. `state` is `closed` once a `settle_and_seal` (the seller
settled and closed) or a `seal` (the payer's withdraw after `request_close`) is
indexed; `closedAt`, `closeKind` and `closeSignature` name the first of them.
Otherwise it is `closing` after a `request_close`, and `open` before.
`refundAtomic` is the deposit minus what was spent, once the channel is closed,
and `null` before; the program sends it to the payer when the channel is paid
out (`distribute`), which can be a later transaction than the close.
`recipients` are the split owners as opened; the first is the seller's payout
address for Gyblos sessions. Every field is public on chain. The list is as
complete as the chain index.

## Chain index

The scheduled run aggregates first, then reads the Solana payment-channel
program (`CHANNEL_PROGRAM` in `@gyblos/config`; code in `src/chain/`), so a slow
RPC never delays the stats. The chain is the only source of settled USDC and
fees: nothing here comes from node reports. Without a database the read is
skipped.

**What it costs.** The program is shared and busy (hundreds of other projects'
transactions a day, bursts of tens of thousands), so the index reads in full
only what concerns Gyblos and spends as few RPC calls as possible:

- It runs on the network's free public RPC (`rpcUrl` in `COLLECTOR_CHAINS`; on
  devnet `DEVNET_RPC_URL`), one call at a time (no JSON-RPC batches, which are
  billed and limited per call anyway), at least 500 ms apart, at most 80 calls
  per run.
- Keyed RPCs are optional secrets, tried in order only when the endpoint before
  fails the run: `COLLECTOR_SOLANA_RPC_URL` (for example Helius, free tier),
  then `COLLECTOR_SOLANA_RPC_FALLBACK_URL` (for example Alchemy). Each is https
  (or http on loopback) with no credentials or fragment; a query may carry the
  provider key, since the URL is never logged. Each gets at most 20 calls per
  run. The run moves on after a refusal (HTTP 403 or 429, or the RPC's limit
  code), a server error (5xx) or a transport failure; an answer the index cannot
  read, or a transaction the RPC lists but cannot return yet, stops the run
  instead.
- The index reads the deployment's network only. On devnet, a key set to a known
  provider's mainnet host is read on that provider's devnet host with the same
  path and key (`CHAIN_DEVNET_HOSTS`: Helius and Alchemy); on mainnet keys are
  used as set. Before an endpoint's first call the run asks its genesis hash
  (`getGenesisHash`); an endpoint of another network (its genesis differs from
  the network's `genesis` in `COLLECTOR_CHAINS`) is refused as a wrong network
  for the rest of the run, never counted as a rate limit, and the run moves to
  the next endpoint (on the last one it fails), so another network's signatures
  are never stored. The check is one more request per endpoint, not counted in
  the call budgets or the logged calls. A passed check is remembered for that
  endpoint URL while the Worker isolate lives, so later runs in the same isolate
  skip it; a new isolate, or a changed URL, asks again. A wrong network is never
  remembered. A check that fails otherwise moves the run on or stops it like any
  call, and is asked again next run.
- The public devnet RPC answers Cloudflare Workers with HTTP 403 (measured
  2026-11-18), so in production each run spends one public call and moves to the
  first key. The public mainnet RPC is not measured from Workers yet; the
  mainnet deployment needs a keyed RPC.
- Every run logs `COLLECTOR_CHAIN_INDEX_RUN` with the calls, refusals and
  wrong-network refusals of the public endpoint and of the keys together
  (`publicWrongNetwork`, `paidWrongNetwork`), whether it moved on and to which
  endpoint (`endpoint=0` public, `1` the first key, `2` the second), what it
  counted, read and followed, the accounts read, and whether work is left
  (`backlog`).
- Measured once on devnet from one machine (not from Cloudflare): reading
  history cost 10 to 18 calls per run with no rate limit; once caught up, an
  idle run costs 1 call, plus one per followed channel and one per hundred
  Gyblos accounts every 30 minutes.

**RPC probe.** `GET /v1/admin/rpc-probe` lets the operator check every endpoint
the index may use before relying on it. It is a route like the others, behind
the same https check, fail-closed check (`503 COLLECTOR_UNAVAILABLE` without
storage or a limiter) and headers, and it spends the per-address upload budget
(`COLLECTOR_IP_LIMITER`), not the stats read budget. It answers only while the
`COLLECTOR_ADMIN_TOKEN` secret is set to at least 32 random characters (only the
length is checked) and the request carries `Authorization: Bearer <token>`
matching it (compared by SHA-256 digest in constant time); otherwise it is the
same `404 NOT_FOUND` as an unknown path. It calls the network's public RPC, then
`COLLECTOR_SOLANA_RPC_URL`, then `COLLECTOR_SOLANA_RPC_FALLBACK_URL`, each even
when an earlier one failed, with two requests each: the genesis check, then one
page of the program's signature list (`before=<signature>` pages back; any other
value is ignored). A key that is set but not a usable URL shows as not
configured. Per endpoint it returns static facts only: whether it is configured,
whether it answered and in how many milliseconds, the page's length, failed
transactions, memos, Gyblos opens, signatures without a block time, newest and
oldest time and slot, and the last signature; on failure, a fixed reason (the
HTTP status, the JSON-RPC error code, the unreadable field, or the error's class
name) and whether it was a refusal (403, 429 or the RPC's limit code) or a wrong
network. It never returns a URL, a key or a provider's error message, its answer
is `no-store`, and it writes nothing.

**What is read, and when.** Finalized data, newest first, in five phases:

- **Gap, forward, history:** the program's signature list
  (`getSignaturesForAddress`, a thousand per call, each with its error, block
  time and memo): new signatures an earlier run could not cover (strictly
  between `gap_until` and `gap_before`), signatures newer than
  `newest_signature`, and history before `backfill_before`, up to 5 pages per
  phase and run, until `CHAIN_INDEX.historyFloorMs` (2026-11-01; earlier history
  is never read). Every listed signature is only counted per UTC day
  (`collector_chain_program_daily`: transactions and failed ones). A transaction
  is read in full (`getTransaction`, jsonParsed, versions 0 and 1) only when it
  succeeded and its memo opens a Gyblos channel.
- **Follow:** each Gyblos channel opened that way is followed through its own
  signature list, polled at most every 30 minutes, up to 40 channels per run:
  half for channels never polled, half for the least recently polled, so a burst
  of new opens (anyone can open one with a Gyblos memo) never starves the
  channels already known. Its later successful transactions are read in full,
  oldest first, at most 20 per poll (the rest wait for the next poll). A closed
  or reclaimed account never stops the follow by itself: the close can be
  observed before the tail holding the final settlement is read. The follow ends
  first-hand: a transaction that zeroes the channel account's lamports — the
  fast-path distribute once the open slot window has passed, or the later
  reclaim otherwise — is the deallocating one, and when the channel's own
  ordered follow reads it, everything the retrieval order exposed before it is
  already indexed and nothing valid can follow. Ordering inside one slot is not
  execution order, so the scan finishes the deallocating slot before stopping:
  reading the zeroing transaction records its slot on the channel row, the
  follow stops once the scan moves past that slot, and the cursor still advances
  monotonically — a spent budget inside the slot only postpones the stop to a
  later poll, never re-reads and never forgets it. That first-hand guarantee is
  bounded by what signature retrieval order exposes, and three retrieval
  residues are accepted rather than fixed here, all pre-existing at scan level.
  First, within one slot retrieval order is not execution order and is not
  guaranteed stable across endpoints, so after a mid-slot cursor the remaining
  same-slot entries can be omitted from later pages and a slot-crossing answer
  can then finalize a tail with valid settlements still unread. Second, the
  initial cursor is the open signature itself, so a valid instruction sharing
  the open slot whose retrieval order places it before the open is never
  returned to the scan at all — no instability, interruption or endpoint fault
  is needed, and the omission can reach any later slot's tail because
  termination still arrives eventually. Third, once a deallocating slot is
  pending, an empty page is read as the end of the tail, and an endpoint that
  does not recognize the cursor — because it lags behind the one that served it
  — can answer empty and finalize an incomplete tail. Issue #689 tracks the
  scan-semantics redesign for those three. Channels already drained before this
  rule instead stop when a poll finds nothing new once the close is at least one
  interval old and a distribute or reclaim is already indexed — row evidence is
  not proof the scan reached it, so for that finite legacy population a batched
  row plus a lagging empty answer can finalize an incomplete tail; that residue
  is accepted rather than re-scanned. That migration also re-enables channels
  dropped for flooding whose accounts later closed, since the rows cannot be
  told apart: each costs one signature call before the flood drops it again, and
  the cost is accepted. Entries still referencing the channel keep the polls
  non-empty — each is read once, and the follow continues at one poll per
  interval. A close re-funded in the same transaction never zeroes, so a channel
  can be kept followed at the cost of locking its rent forever, the same
  griefing as never closing it. Channels closed before this rule are re-enabled
  once by migration 0010 — those with a stored follow position, resumed from it:
  the writes are idempotent, so nothing counts twice.
- **Accounts:** the accounts of the channels touched, of any never read, and of
  every Gyblos channel not closed whose state is older than 30 minutes
  (`getMultipleAccounts`, a hundred per call).

Each stored stretch is written in one transaction with the cursor that covers it
(`collector_chain_cursor`, a channel's `follow_until`), so every signature is
counted once and a failed run resumes where it stopped. A forward read that
finds nothing new writes the same cursor back with the run's time (`updated_at`)
and nothing else, so it marks no day dirty. The cursor also keeps the slots of
`newest_signature` and `gap_until`: a page holding older signatures (a lagging
node that ignored `until`) is refused rather than counted twice. A lease
(`lease_until`, 15 minutes) makes a run that overlaps another skip
(`skipped=true` in its log line). The lease is taken before the cursor is read,
and every write of the run carries its lease token: the cursor, the program
counts, the follow positions, the transaction rows and the account states all
apply only while the run still owns the lease. Every write batch reads the lease
back inside its own transaction; when it no longer matches, every statement
no-ops on its lease fence and the run starts no further RPC work — no more
pages, follows or account reads. The durable progress it reports (`listed`,
`flooded`, the cursor) only ever reflects what landed, while the activity
counters (`read`, `undecodable`, `followed`, `channels`) still describe RPC work
the run actually spent, including work a rejected batch kept out of the index.
Either way the run cannot move the cursor over a newer holder's state, count a
stretch the cursor will never cover, mark a dirty day, or commit rows whose
stale indexing time the aggregation scan would never pick up. A failed list
phase does not stop the follow and account phases; the first failure is logged
after them. After a full page, a gap answered empty is closed only when the
signature right before `gap_before` is `gap_until` (one more call); otherwise it
is a lagging RPC, retried next run. A transaction the RPC lists but cannot
return (`null`), an empty page for a range known to hold signatures, a spent
call budget or any RPC error stops the run there. A failure logs
`COLLECTOR_CHAIN_INDEX_FAILED` with the phase (`gap`, `forward`, `backfill`,
`follow`, `accounts`, `release` or `start`), the error class, a static reason
(an HTTP status, an RPC error code, a shape location) and the calls per
endpoint, never a URL, which may carry a provider key. The lease release only
clears the row while the run still owns it; a failed release is logged
separately as `release`, after the run's own failure if there was one. A secret
that is set but rejected logs `COLLECTOR_CHAIN_INDEX_FAILED config`.

`read_to`, on the cursor and on each followed channel, is the time of the last
run that read everything new in that list. It moves with `updated_at` when there
is nothing new, and stays when a read fails or stops half way; `followed_at`
moves with every poll.

**How a transaction is read** (`src/chain/decode.ts`, @x402/svm 2.28): every
top-level program instruction by its one-byte discriminator — open (1), settle
(2), top_up (3), settle_and_seal (4), request_close (5), seal (6), distribute
(7), reclaim (9) — with its channel and parties from the account list, open's
salt, deposit, open slot and splits, top_up's amount, and distribute's splits. A
settle's cumulative amount is the voucher of the Ed25519 instruction right
before it, counted only when the voucher names the same channel (and, for
settle_and_seal, when it says it carries one). The net token change per owner
and mint is stored as it happened: what distribute actually paid (seller, Gyblos
fee, refund, or a payout the program redirected to its treasury), and what open
and top_up deposited. Amounts are exact decimal text.

Anyone can send transactions to the program. A **failed** transaction is stored
with no instructions or token changes. A program instruction of a successful
transaction this decoder cannot read is counted in `undecodable`, never guessed
and never fatal. Program calls made through another program (inner instructions)
are not read; their token changes are.

| Table                           | One row per                | Notes                                                                                                   |
| ------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------- |
| `collector_chain_txs`           | Transaction read in full   | Slot, block time (ms), failed, undecodable, first memo (untrusted text).                                |
| `collector_chain_instructions`  | Program instruction        | Kind, channel, parties, amount, voucher cumulative, splits.                                             |
| `collector_chain_token_deltas`  | Transaction × owner × mint | Net token change; the basis of settled USDC, fees and refunds.                                          |
| `collector_chain_channels`      | Channel                    | Parties and terms from open; deposit, settled, payout, status from its account; whether it is followed. |
| `collector_chain_cursor`        | Run state                  | Newest signature known, the open gap, where history stopped, done, when the list was last read.         |
| `collector_chain_program_daily` | UTC day                    | The whole program's listed transactions and failed ones (none read).                                    |

**Channel state.** After storing, the run reads the account of every channel a
successful instruction named (and any never read): status (open, sealed,
closing, distributed), deposit, settled cumulative amount and payout watermark.
A missing account was reclaimed (`closed`); an account the program does not own,
or of another size, holds no channel (`unknown`). Both keep the last known
amounts.

**Gyblos traffic is a claim.** The program is shared. A channel is marked
`gyblos` when its open memo is Gyblos terms (`gyblos:`) or a Gyblos payment
session (`gyblos/payment-session/v1:`); only those channels are read in full. A
channel opened without that memo is never read, even if a distribute later pays
the Gyblos treasury (only a transaction read for a Gyblos channel can still mark
another channel it names). Anyone can make either claim, with any mint: metrics
built on it must filter by the USDC mint and say the label is self-declared.

### Chain aggregates

The same scheduled run recomputes chain days (`src/aggregate-chain.ts`,
migration `0004_chain_aggregates.sql`, table `collector_agg_chain_daily`) after
the receipt days, with their own scan cursor (`collector_agg_chain_state`),
dirty set (`collector_agg_chain_dirty_days`) and batch per day. The chain step
never throws: a failed chain scan (logged
`COLLECTOR_AGGREGATION_FAILED chain scan`) or chain day (`chain <days>`) is
retried next run and never holds back receipt or observation days or the chain
index that runs after. A day is the UTC day of the block time. The chain scan
marks dirty:

- the days of transactions indexed since the previous scan (`indexed_at`);
- every day of a channel that a newly indexed open or distribute names, so an
  open read after its settles (history is read newest first) or a later Gyblos
  claim recomputes the channel's earlier days;
- the days of a channel's settles at or after a newly indexed settle, since an
  older settle changes what later ones added, and every settle day of a channel
  after a newly indexed top-up, since deposits cap what settles count. Every
  mark is driven from the newly indexed transactions through indexes, so its
  cost follows what is new, and a new settle never re-marks the channel's whole
  history.

Before the first chain scan every indexed day is marked, and a formula change
re-marks every chain day aggregated with another version. Each dirty day gets
one row per scope: `program` (the whole program: only `transactions` and
`failed`, from its signature list counts; every other column is zero) and
`gyblos` (channels claiming Gyblos traffic, read in full); a scope with no
activity that day has no row.

- **Counts** (`gyblos`): successful transactions with an instruction in scope;
  top-level instructions by kind; distinct channels, payers and payees;
  `undecodable`: read transactions with a program instruction the decoder could
  not read (such a transaction is also in `transactions` when another of its
  instructions was read).
- **Amounts** count channels in the network's USDC mint only, as decimal
  strings. `deposited`: open deposits plus top-ups. `settled`: each settle's
  signed cumulative, capped at the channel's deposits, above the highest one the
  channel settled before it, in chain order (a channel address derives from its
  open slot, so it is never reopened): alternating vouchers never add twice, and
  a self-signed cumulative never settles money the channel never held.
- **Payouts** are the positive USDC changes in distribute and reclaim
  transactions, by who received them: `gyblosFees` (the Gyblos fee treasury),
  `programTreasury` (the program's own treasury: rounding residual and
  redirected payouts), `refunded` (the payer of a channel the transaction names,
  or the payer a distribute or reclaim names itself, so a refund still counts
  when the channel's open was never read) and `paidOut` (a payee or distribute
  recipient). `AGGREGATES.formulaVersion` 4 added the payer a distribute or
  reclaim names itself, so every day is recomputed once. Owners the channels do
  not name never count, and a transaction whose payouts exceed what left its
  channels' vaults (a transfer bundled with the payout) counts none, so payouts
  never exceed what the program released. Within that bound a payer can still
  move its own refund to a payee it controls. Payouts are per transaction, so in
  the `gyblos` scope a transaction counts only when every distribute and reclaim
  in it is for a Gyblos channel.
- **Bounds:** sums use SQLite `total()`, so no value, however large, makes a day
  fail; they are exact below 2^53 atomic units (about 9 billion USDC) and
  saturate above. Instructions run through another program (CPI) are not read,
  so they are not counted.

The explorer reads these aggregates through `GET /v1/stats/chain` (see
[Chain stats](#chain-stats)). Each deployment counts its own network's fee and
program treasuries (see [the network facts](configuration.md#network)). Paid
receipts are matched to indexed channels only to decide whether their amounts
count as authorized usage (see the formulas); they are never reconciled against
settled amounts.

## Order of checks

The cheapest checks run first, and nothing expensive happens before the request
is signed:

1. HTTPS, storage and all four limiters present.
2. Per-address limit: IPv4 by address, IPv6 by `/64`. The address is never
   stored or logged. Public stats reads spend their own per-address budget
   (`COLLECTOR_READ_LIMITER`), so readers and uploads never block each other.
3. JSON content type, then a body cap enforced from `Content-Length` or while
   streaming, before buffering.
4. Strict UTF-8, JSON and depth checks; the envelope structure and party binding
   (`parseReceiptUpload`).
5. The envelope signature: one Ed25519 verification.
6. The clock window.
7. The per-uploader limit. It runs only after the signature, so unsigned junk
   cannot spend another node's allowance.
8. Each receipt verified once, by the public policy: up to 100 Ed25519
   verifications.
9. Each receipt plausible (`plausibleReceipt`): the seller's signed `receivedAt`
   at most 30 days before the envelope's `sentAt` and at most one hour after it
   (the seller's and the uploader's clocks may differ); `amountAtomic` and
   `feeAtomic` at most 10^12; every token count at most 10^8. One implausible
   receipt refuses the envelope with `INVALID_UPLOAD`; the uploader then retries
   one receipt at a time and skips it. Old days cannot be rewritten, and a
   receipt kept on a node for more than 30 days is no longer counted.
10. The shared write budget, spent only by fully verified uploads.
11. One storage read and one transactional write.

## Storage

D1 tables are declared once with Drizzle and created by the migrations; tests
keep both identical. Migrations are generated with drizzle-kit from
`src/schema.ts` (`pnpm collector:db:generate --name <change>`, configured in
`apps/metrics-collector/drizzle.config.ts`); never write migration SQL by hand.
The files `0001` to `0007` were written by hand before drizzle-kit, are applied
in production and stay byte-for-byte unchanged. drizzle-kit's baseline
(`migrations/meta/`, journal entry `0007_model_observed`) makes the generated
files start at `0008_<change>.sql`, and Wrangler applies only those not yet
applied. Apply migrations to the remote database only with founder approval.

| Schema file                    | Migration                                    | Tables                                                                                                                                                                                                                                              |
| ------------------------------ | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/schema.ts`                | `0001_metrics_collector.sql`                 | Raw envelopes, reports, receipts, conflicts, observations                                                                                                                                                                                           |
| `src/schema-aggregates.ts`     | `0002_metrics_aggregates.sql`                | `collector_agg_*`, `collector_first_seen`                                                                                                                                                                                                           |
| `src/schema-chain.ts`          | `0003_chain_index.sql`                       | `collector_chain_*`                                                                                                                                                                                                                                 |
| `src/schema-model-observed.ts` | `0007_model_observed.sql`                    | `collector_agg_model_observed_daily`                                                                                                                                                                                                                |
| `src/schema-aggregates.ts`     | `0008_day_coverage.sql`                      | `collector_agg_days`, an index on `first_day`                                                                                                                                                                                                       |
| `src/schema-chain.ts`          | `0009_chain_channel_dealloc_slot.sql`        | Adds `dealloc_slot` to `collector_chain_channels`, the slot that deallocated a closed channel's account; additive, applied before deploying                                                                                                         |
| `src/schema-chain.ts`          | `0010_chain_refollow_closed.sql`             | Data only: sets `following` again on closed Gyblos channels with a stored follow position, applied once, only after a worker that reads `dealloc_slot` is deployed                                                                                  |
| `src/schema-aggregates.ts`     | `0011_seller_hourly_by_seller.sql`           | An index on `collector_agg_seller_hourly` (`seller_node_id`, `hour`) for seller windows                                                                                                                                                             |
| `src/schema-aggregates.ts`     | `0012_agg_seller_daily_by_model.sql`         | An index on `collector_agg_seller_daily` (`model_id`, `variant`, `quantization`, `day`, `paid`) for exact model lookups, applied before deploying                                                                                                   |
| `src/schema-model-observed.ts` | `0013_agg_model_observed_daily_by_model.sql` | An index on `collector_agg_model_observed_daily` (`model_id`, `variant`, `quantization`, `day`, `paid`) for exact model lookups, applied before deploying                                                                                           |
| `src/schema-aggregates.ts`     | `0017_seller_speed.sql`                      | `collector_agg_seller_speed_daily` and `collector_agg_seller_speed_hourly`, the decode speed histograms per seller, model and paid flag; additive, apply before deploying the Worker, and formula 7 recomputes every day once                       |
| `src/schema-aggregates.ts`     | `0018_seller_first_text.sql`                 | `collector_agg_seller_first_text_daily` and `collector_agg_seller_first_text_hourly`, the buyer end-to-end time to first text per seller, model and paid flag; additive, apply before deploying the Worker, and formula 8 recomputes every day once |
| `src/schema-probe.ts`          | `0019_seller_probe.sql`                      | `collector_probe_observations`, `collector_agg_probe_hourly` and `collector_agg_probe_daily`, the [seller probe](#seller-probe) apart from real use; additive, apply before deploying the Worker                                                    |
| `src/schema-chain.ts`          | `0020_chain_read_to.sql`                     | Adds `read_to` to `collector_chain_cursor` and `collector_chain_channels`: the last run that read everything new in that list                                                                                                                       |
| `src/schema.ts`                | `0021_observations_request_seller.sql`       | Rebuilds `collector_observations_by_request` on (`request_id`, `seller_node_id`) so receipt-first rollups probe only the seller's observations; apply before relying on the new plan                                                                |

Drizzle cannot declare `WITHOUT ROWID`, so tables created by generated
migrations are ordinary rowid tables, and a change that makes drizzle-kit
rebuild a baseline table (one SQLite cannot `ALTER`) is rejected by a test and
needs a founder decision. Never run drizzle-kit `push`, `pull` or `introspect`
against the D1 database: they would rebuild every table the same way (the config
has no credentials). A data-only change (`UPDATE`, `DELETE`, backfill, like
`0006`) is the one exception to generated SQL:
`pnpm collector:db:generate --custom --name <change>` creates the journaled
file, whose body holds only reviewed data statements.

Drizzle records the envelopes' unique (uploader, nonce) as an index named
`collector_envelopes_uploader_node_id_nonce_unique`, while the live table
enforces it with the inline `UNIQUE` of `0001`. Removing or changing that
`unique()` would generate a `DROP INDEX` that fails on D1, so a test pins it;
changing it needs a hand-reviewed table rebuild approved by the founder.

Raw rows are append-only. Envelopes are never pruned: a conflict's signed
receipt is kept only in its envelope's `signed_json`. Nothing stores an IP, a
request header, a prompt, a response or an endpoint address.

| Table                          | One row per                      | Holds                                                                                                                                                                         |
| ------------------------------ | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `collector_envelopes`          | Accepted envelope                | The canonical signed envelope and its signature (re-verifiable), uploader, role, client kind/version/platform/arch, `sent_at`, `received_at`, skew, unique (uploader, nonce). |
| `collector_reports`            | Item per reporting side          | The receipt key and digests, the uploader's `stored_at`, `started_at` and offer facts, and an advisory merge label.                                                           |
| `collector_receipts`           | Request (seller, buyer, request) | The first accepted version: digests, status, normalized seller fields for aggregation, the receipt, and the first report time per side.                                       |
| `collector_conflicts`          | Conflicting report               | Seller or buyer conflict. The signed receipt is in its envelope.                                                                                                              |
| `collector_observations`       | Telemetry event                  | Type, the uploader's `at`, request id, seller, model, and the validated record (other fields read with `json_extract`).                                                       |
| `collector_probe_observations` | Probe telemetry event            | The same columns, for events uploaded by a configured [seller probe](#seller-probe).                                                                                          |
| `collector_status_history`     | Status change                    | Insert as seller-only, bilateral or disputed, and a later upgrade.                                                                                                            |

**Query cost.** One upload costs one typed read for all its keys and one
transactional batch:

- The envelope insert.
- Report inserts, chunked.
- One set-based conflict insert, compared against the stored rows.
- Receipt upserts, chunked. They never replace a first seller record or a first
  buyer attestation.
- One set-based history insert.
- One set-based first-report-time update.

Nothing runs once per receipt beyond chunking. Multi-row statements stay under
D1's limit of 100 bound parameters per statement. A test pins the cost: 6
statements for one receipt and at most 30 for 50. The batch is one transaction:
a replayed nonce aborts it and nothing is written.

The shared write budget is the only ceiling on growth from free node keys, and
Cloudflare counts it per location, so it is approximate.

## Code layout

| Layer       | Files                                                                                                                                                                                                                       |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Entry       | `src/worker.ts`: bindings, the scheduled run and the stats edge cache; inert on import.                                                                                                                                     |
| HTTP        | `src/app.ts`, `src/http.ts`, `src/stats-routes.ts`, `src/rpc-probe.ts`; shared runtime rate-limit key: `@gyblos/runtime/ip-key`.                                                                                            |
| Use cases   | `src/ingest.ts`, `src/ingest-observations.ts`, `src/stats.ts`, `src/stats-window.ts`, `src/stats-chain.ts`, `src/stats-chain-txs.ts` (with its read port)                                                                   |
| Policy      | `@gyblos/core/public-receipts`: receipt verification, classification and merge rules.                                                                                                                                       |
| Storage     | `src/storage.ts` (port), `src/storage-d1*.ts` and `src/storage-memory.ts` (adapters)                                                                                                                                        |
| Aggregation | `src/aggregate*.ts`, `src/sql-primitives.ts`                                                                                                                                                                                |
| Stats reads | `src/stats-store.ts` (port), `src/stats-read*.ts`, `src/stats-window*-read.ts`, `src/stats-reader.ts` (both combined) and `src/stats-coverage.ts` (D1); `src/windows.ts` (hour-grid windows); `src/stats-chain-txs-read.ts` |
| Chain index | `src/chain/`: the scheduled read (`indexer.ts`, `list.ts`, `follow.ts`), call budgets and fallback (`endpoints.ts`), the RPC client, decoding and writes; `src/schema-chain.ts`                                             |
| Network     | `src/network.ts`: the `COLLECTOR_NETWORK` value to its `COLLECTOR_CHAINS` entry, or none (fail closed)                                                                                                                      |
| Values      | `src/constants.ts`, `src/errors.ts`                                                                                                                                                                                         |

## Cost

D1 bills rows read, rows written and storage; statements and round trips set
latency. `pnpm d1:analytics` reads seven complete UTC days of account-level D1
analytics and the size of both databases; the discovery index's
[Cost](discovery-index.md#cost) section explains its inputs. Baseline for
`gyblos-collector`, 2026-11-20 to 2026-11-26:

```text
database          size MB  read queries  write queries  rows read  rows written  p50 ms  p95 ms
----------------  -------  ------------  -------------  ---------  ------------  ------  ------
gyblos-collector  4.23     41086         16077          1321991    29697         0.28    2.65
```

`pnpm d1:bench` runs one aggregation over three synthetic receipts per day on 1
and on 31 pending days (the most one run takes), and window reads over those 31
aggregated days (network in 30 daily buckets and in 100 `range=all` buckets,
chain in 30 daily buckets over a funded Gyblos channel per day with a settle and
a balanced distribute payout), against the SQLite-backed D1 test harness:

```text
operation            statements  round trips  batches  max params  full scans
-------------------  ----------  -----------  -------  ----------  ----------
agg.day1             55          9            3        6           8
agg.days31           1135        39           33       6           128
window.network30     6           1            1        2           0
window.networkAll    6           1            1        2           0
window.chain30       5           1            1        9           5
```

Each pending day is one batch of 36 statements; the run adds its scan batch, the
chain scan batch and six reads. Full scans grow with the pending days because
each day's batch has statements whose plan scans an intermediate result. The
chain window's full scans are its grouped intermediate results and the
single-row index cursor. `tests/d1-load.test.ts` caps every row at these counts.

## Operations

Deploying, applying remote migrations, setting secrets and rebuilding aggregates
for this service is a maintainer procedure kept outside the repository. Uptime
and problem-code alerting for the public service is in
[Public service alerts](public-service-alerts.md).

Buyer observations with `firstTextMs` need a collector that knows the field: an
older one refuses the whole upload, because ingest rejects any undeclared field,
and the buyer drops observations it cannot send. Apply migration 0018 and deploy
the collector before releasing buyers that send it.

`payoutsReadTo` needs migration 0020, applied before deploying: it adds the
`read_to` columns that every run writes. The field stays `null` until the first
run of that version, and a channel counts from its open until its next poll, so
the time can look old for about 30 minutes after deploying.

The seller probe needs migration 0019 and a collector that reads
`COLLECTOR_SELLER_PROBE_NODE_IDS`, with the probe's NodeId set in that secret,
before the probe's first run; otherwise its requests count as real use. After
setting it, check the Worker log for `COLLECTOR_SELLER_PROBES_INVALID`: an entry
that is not 64 lowercase hex characters is ignored.

Migration 0009 is additive and safe to apply before deploying: every follow poll
selects `dealloc_slot` and normal follow updates write it, so the column must
exist before this version runs. Migration 0010 must only be applied once a
worker running this version is deployed: an older worker would poll the
re-enabled closed channels indefinitely, since their accounts are never read
again. Recovery is at the mercy of endpoint retention — a ledger that has purged
a victim's tail cannot return it. The resource names, bindings and Cron Trigger
are in `apps/metrics-collector/wrangler.jsonc`, the mainnet ones in its
`mainnet` environment. To check the deployed collectors:

```sh
curl -s https://collector.gyblos.com/v1/health
curl -s https://collector-mainnet.gyblos.com/v1/health
```

The output is similar to the following:

```text
{"ok":true}
```
