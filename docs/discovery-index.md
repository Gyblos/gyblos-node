# Discovery index Worker

`apps/discovery-index` (`@gyblos/discovery-index`) is the reference discovery
index: a Cloudflare Worker built with Hono and served at
`https://discovery.gyblos.com`. It implements the wire contract in
[discovery.md](discovery.md#running-an-index-wire-contract), which the
`@gyblos/discovery-http` client follows. Every record check goes through
`@gyblos/protocol` (`parsePublicV2`, `validatePublicV2Time`, `controlVerify`,
`verifyPublicV2` and `referenceV2`); the app keeps no copy of the record rules.

This page is the contributor reference: endpoints, publish modes, security
model, caching, uptime, seller GitHub claims and storage. Deploying the Worker,
applying remote migrations, changing its secrets and operating registrations are
maintainer procedures kept outside the repository, and each needs founder
approval.

## Endpoints

Routes sit at the root of the index host. The client base URL is
`https://discovery.gyblos.com/v1` on devnet and
`https://discovery-mainnet.gyblos.com/v1` on mainnet (`DISCOVERY_INDEX_URLS` in
`@gyblos/config/discovery`).

| Route                              | Purpose                                                                                                       |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `POST /v1/records`                 | Publish one signed public v2 catalog, presence or withdrawal.                                                 |
| `GET /v1/sellers`                  | List live sellers of one model, paged by an opaque cursor.                                                    |
| `GET /v1/models`                   | List models from live sellers, ordered by seller count.                                                       |
| `GET /v1/models/catalog`           | The Iroh list with each model's `family`, `lab`, `source` and `categories` ([Model catalog](#model-catalog)). |
| `GET /v1/uptime?node=`             | Public uptime of one NodeId over the last day, week and month ([Uptime](#uptime)).                            |
| `GET /v1/versions[?node=<NodeId>]` | Active seller counts by release, or one active seller’s declared release.                                     |
| `GET /v1/network`                  | Every known seller, online, offline or unpublished, with counts ([Network](#network)).                        |
| `GET /v1/network/history`          | Average and peak sellers online per bucket of a window of whole hours ([Network history](#network-history)).  |
| `GET /v1/offers/history`           | Catalog periods and their exact prices, by NodeId or model ([Offer history](#offer-history)).                 |
| `GET /v1/health`                   | `{ ok: true, records, publish }`: unexpired record count and [publish mode](#publish-modes).                  |
| `POST /v1/registrations`           | Register a NodeId for publishing once it is bound in the 8004 agent registry.                                 |
| `POST /v1/identity/github`         | Submit a node-signed GitHub claim; the index checks its gist ([GitHub claims](#github-claims)).               |
| `GET /v1/identity/github/<NodeId>` | One seller's GitHub claim and the state of its last check.                                                    |
| `POST /v1/profile`                 | Set or clear a seller's node-signed display name ([Seller names](#seller-names)).                             |
| `GET /v1/profile/<NodeId>`         | One seller's display name, with its signed claim.                                                             |

The [transport selector](discovery.md#transport-selection) on `/v1/sellers` and
`/v1/models` defaults to the Iroh view. `transport=https` selects sellers with a
current signed HTTPS route. `transport=auto` includes all three modes without
double counting sellers. Only the explicit seller queries return the proof
containing the public origin. The index validates that proof on each presence
publication.

Common behavior:

- **HTTPS only.** A request whose URL is not `https` gets
  `400 {"error":"HTTPS_REQUIRED"}` for every method and path, before storage or
  any rate limit. There is no redirect, so a `POST` body sent over `http` is
  never replayed. The check reads the scheme the client used; it needs no
  `CF-Visitor` header.
- **Unknown routes** answer `404 {"error":"NOT_FOUND"}`.
- **Headers.** Every response carries `X-Robots-Tag: noindex` and
  `X-Content-Type-Options: nosniff`. `GET` and `HEAD` on `/v1/sellers`,
  `/v1/models`, `/v1/models/catalog`, `/v1/uptime`, `/v1/versions`,
  `/v1/network`, `/v1/network/history`, `/v1/offers/history`, `/v1/health`,
  `/v1/identity/github/<NodeId>` and `/v1/profile/<NodeId>` carry
  `Access-Control-Allow-Origin: *` on every status, errors included. A `200`
  from `/v1/sellers`, `/v1/models`, `/v1/models/catalog`, `/v1/uptime`,
  `/v1/versions`, `/v1/network`, `/v1/network/history`, `/v1/offers/history`,
  `/v1/identity/github/<NodeId>` or `/v1/profile/<NodeId>` carries
  `Cache-Control: public, max-age=10`; everything else carries
  `Cache-Control: no-store`.

## Publish modes

Reads are always public. Who may publish depends on two inputs: the optional
Worker secret `DISCOVERY_PUBLISH_ALLOWLIST` and whether the `DISCOVERY_DB`
database is bound (registrations live there). `/v1/health` reports the mode in
`publish`, never the NodeIds.

| Mode         | When                                       | Who may publish                                                    | Others get                  |
| ------------ | ------------------------------------------ | ------------------------------------------------------------------ | --------------------------- |
| `registered` | No usable allowlist secret, database bound | NodeIds admitted through `POST /v1/registrations`                  | `403 PUBLISH_NOT_ALLOWED`   |
| `allowlist`  | The secret lists NodeIds                   | Listed NodeIds, plus registered NodeIds when the database is bound | `403 PUBLISH_NOT_ALLOWED`   |
| `open`       | The secret is exactly `*` on devnet        | Any NodeId with a valid self-signature                             | (none)                      |
| `closed`     | No usable allowlist secret and no database | Nobody: `POST /v1/records` answers `503` before the body is read   | `503 DISCOVERY_UNAVAILABLE` |

The deployed Worker always binds the database, so in production the mode is
`registered` unless an allowlist secret is set. Deleting the allowlist secret
therefore does not stop publishing: registered NodeIds keep publishing.

Only a devnet Worker (`DISCOVERY_NETWORK` missing or `devnet`) honors `*`. On
the [mainnet index](#mainnet-index), or with any other `DISCOVERY_NETWORK`
value, `*` counts as no allowlist and the mode stays `registered`, so a mistyped
secret cannot open publishing to every NodeId.

The allowlist secret holds comma-separated lowercase 64-hex NodeIds, at most
1,000 (Cloudflare's 5 KB secret limit allows fewer in practice). Whitespace
around commas is ignored and duplicates collapse. A missing or empty value, or
any malformed entry (uppercase, wrong length, an empty item such as a trailing
comma, `*` mixed with NodeIds, too many entries), counts as no allowlist.
NodeIds are public keys; the list is a secret only so that it lives outside the
repository and changes without a commit. It is never logged or returned.

Admission is a cheap check on the claimed `nodeId`, before the signature:

1. An allowlisted NodeId is accepted without reading the registration tables.
   Revoking a NodeId therefore has no effect while it stays on the allowlist.
2. Otherwise, with the database bound, the index reads whether the NodeId's
   registration is `active`.
3. A refused NodeId gets `403 PUBLISH_NOT_ALLOWED` before signature
   verification, any record storage read and the per-NodeId limit, so it
   consumes no NodeId allowance.

An admitted NodeId continues through the full path (signature, stale check,
per-NodeId limit, references, caps), so the signature still proves the claim.
Registered NodeIds count toward `maxNodes` like any other.

`createDiscoveryIndex` takes the parsed allowlist as `publishers`
(`{ mode: 'open' }`, `{ mode: 'allowlist', nodeIds }` or undefined) and the
registration store as `registrations`. The Worker parses the secret once per
isolate.

## Seller registration (registrations)

A seller is admitted when its NodeId is already registered in the 8004 agent
registry for the index's network:

1. The seller registers its NodeId in the 8004 agent registry, paying with its
   own wallet.
2. The seller runs `gyblos seller register` (see
   [running-a-node.md](running-a-node.md#seller-registration-beta-registration)).
   The client posts `{"nodeId":"<64 hex>"}` to `POST /v1/registrations` (JSON,
   at most 512 bytes). The request carries no secret and no contact.
3. The index reads the registry itself and stores the NodeId as `active`.

The index checks the request in this order:

1. Per-IP and publish rate limits, then content type, size and strict shape. A
   malformed request is `400 INVALID_REGISTRATION` before the chain is read.
2. The registration store. An active NodeId answers
   `200 {"ok":true,"status":"active"}`, and a revoked one `403 NODE_REVOKED`,
   without reading the chain.
3. The registry, through the RPC secret. No binding for the NodeId is
   `403 IDENTITY_NOT_REGISTERED`. An RPC outage, or a binding for another
   NodeId, is `503 DISCOVERY_UNAVAILABLE`.
4. A successful atomic admission answers `201 {"ok":true,"status":"active"}`. If
   a concurrent request admitted the NodeId first, it answers `200`; if the
   NodeId was revoked meanwhile, `403 NODE_REVOKED`.

What the index stores for the NodeId (migration `0003_registrations.sql`, with
`0015_open-registrations.sql` dropping the obsolete per-registration invite
hash): the owner and asset the registry bound (read from the chain, not the
request), `active` or `revoked`, the registration time, and the two-letter
country Cloudflare derives from the request IP, when present. No IP address, IP
fingerprint or contact is stored. The legacy `discovery_invites` table is not
used by the registration path; it remains only because it is part of the already
applied schema history. It still holds the operator-only contact and NodeId of
each invite redeemed before registration opened; the public privacy page says
so.

The index has no admin route. Maintainers revoke NodeIds and readmit them with
`apps/discovery-index/scripts/admin.ts` (`pnpm index:revoke` and
`pnpm index:restore`), which write to the remote database through Wrangler. A
revoked NodeId's publishes and registrations are refused until restore.
`--dry-run` prints the compiled SQL without running anything. These scripts,
`pnpm index:models`, `pnpm index:github-claims` and `pnpm index:seller-profiles`
act on the devnet index; add `--env mainnet` to act on the
[mainnet index](#mainnet-index) instead. Any other `--env` value is refused, and
the scripts ignore `CLOUDFLARE_ENV`, so only `--env` selects the index.

Registration needs two more pieces of configuration:

- **RPC secret:** `DISCOVERY_SOLANA_RPC_URL`, an RPC URL for the Worker's
  network: devnet for `discovery.gyblos.com`, mainnet for the
  [mainnet index](#mainnet-index). The reader refuses query strings, so a
  provider key must be in the URL path; a `?api-key=` URL is refused. Without
  the secret, `/v1/registrations` answers `503`. The public
  `api.devnet.solana.com` answers `403` to Workers.
- **Network:** the `DISCOVERY_NETWORK` variable picks the 8004 registry the
  reader checks and the network a catalog's offers must be priced on, `devnet`
  or `mainnet`. Without it the Worker reads devnet; any other value leaves
  `/v1/registrations` at `503` and keeps open publishing off, and the catalog
  check reads it as devnet. The RPC URL must serve the same network: a genesis
  mismatch is also `503`.
- **Workers runtime:** the reader comes from `@gyblos/identity`, which pulls
  `@gyblos/config`. The Worker sets `nodejs_compat` for its Node path helpers,
  and maps the reader's `redirect: 'error'` (unsupported on Workers) to
  `manual`, so a redirect is refused as a non-OK response.

## Security model and limits

A catalog can list
[execution profiles](../packages/protocol/SPEC.md#model-execution-profiles) per
model. The index keeps the whole signed record, including unknown profile names,
so a buyer can verify its signature, sequence and digest. Discovery counts
describe announced models. A buyer filters those offers by compatibility after
verification. The CLI's indexed seller rows and the catalog of available offers
omit incompatible listings. Direct configuration and remembered model names can
still name a model with no compatible live offer.

The index is an untrusted cache. Acceptance proves only that the NodeId key
signed a record; clients re-verify everything.

- **Fail closed.** Without the `DISCOVERY_DB` binding or any of the three
  rate-limit bindings, every route answers `503 DISCOVERY_UNAVAILABLE`, as does
  any storage failure. Errors are static codes; input is never echoed and
  nothing is logged.
- **Development relaxation.** `createDiscoveryIndex({ development: true })`
  replaces missing limiters with in-memory counters (120 accepted records per
  NodeId per minute) and accepts `http`, only for requests to a loopback host.
  It never relaxes storage or publish admission. The Worker entry
  (`src/worker.ts`) always passes `development: false`, so a local
  `wrangler dev` needs `--local-protocol https`.
- **Publish order.** Per-IP limit, the 34,816-byte body cap (`413`), publish
  limit, content type, strict JSON, the admission check on the claimed NodeId
  (`403`), then shape, lifetime and the self-signature. A catalog must price its
  offers on the index's own network, else `400 CATALOG_NETWORK_MISMATCH`, and in
  the mint that network pins (mainnet USDC; devnet pins none), else
  `400 CATALOG_ASSET_MISMATCH`: a free-only mainnet seller set up with another
  mint cannot be listed, and a seller with a paid offer is refused at startup
  (`SELLER_PAYMENT_NETWORK_MISMATCH`). Only then is the stored high-water mark
  checked: stale replays are `409`. Catalog references follow, then one atomic
  write checks freshness, the current catalog, capacity and the NodeId allowance
  together. Invalid references are `400` without spending allowance; a full
  NodeId budget is `429` without advancing the sequence.
- **Strict JSON.** Invalid UTF-8, a BOM, duplicate members, nesting deeper than
  16, non-canonical or unsafe numbers, `-0` and bad escapes are
  `400 INVALID_RECORD`. Post the signed envelope compact (no padding, no
  needless escapes); it is stored and served byte-for-byte as posted.
- **Sequence and references.** One high-water mark per NodeId, shared by all
  three kinds, kept for one maximum catalog lifetime past the record's expiry.
  Presence and withdrawal must reference the NodeId's current, live,
  non-withdrawn catalog under `referenceV2` rules, else `UNKNOWN_CATALOG`. A
  withdrawal hides the seller until a higher catalog arrives. An expired
  withdrawal stays effective until its catalog expires or is replaced.
- **Renewal.** When a seller that is online publishes a new catalog, the index
  stores it apart (`discovery_waiting_catalogs`) and keeps listing the previous
  catalog and presence, with their own expiry. The new catalog is already the
  current one for references. Its presence makes it the listed one, in the same
  atomic write; its withdrawal takes the seller off the list at once. Until the
  presence arrives, a changed model or price shows the previous value; the price
  a buyer pays comes from the seller's signed quote.
- **Capacity.** At most 10,000 tracked NodeIds; a new NodeId beyond that is
  `429`. Capacity and the current catalog are checked in the same atomic write
  as the high-water update. Expired rows are pruned when a new NodeId publishes,
  at most once a minute per isolate. In open mode, distributed publishers can
  fill and renew these slots and block new sellers: the cap bounds current
  records, not the [offer history](#offer-history), which grows with every
  distinct catalog until its retention ends; it is not Sybil resistance.
- **Registration oracle.** Every not-yet-admitted, well-formed NodeId costs a
  chain lookup after the per-IP registration limit. That limit bounds one
  client, but it is neither a worldwide chain-lookup budget nor Sybil
  resistance: distributed clients can spend RPC capacity, and RPC failure closes
  registration as `503` without affecting already admitted publishers.
- **Privacy.** No IP address, header, session or request metadata is stored or
  logged; rate-limit keys go only to Cloudflare limiters. Workers Logs keeps,
  for 7 days, the problem codes the Worker writes on its scheduled runs and
  possibly uncaught exceptions. Invocation logs, which hold request metadata,
  and traces are off.

Rate limits:

| Limit                               | Key                                     | Budget                                   | Consumed by                                                                                                                                                                                          |
| ----------------------------------- | --------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DISCOVERY_IP_LIMITER`              | client IPv4 address, or IPv6 /64 prefix | set in `wrangler.jsonc`                  | every request                                                                                                                                                                                        |
| `DISCOVERY_PUBLISH_LIMITER`         | client IPv4 address, or IPv6 /64 prefix | set in `wrangler.jsonc`                  | publishes and registrations                                                                                                                                                                          |
| `DISCOVERY_READ_LIMITER`            | constant key `global`                   | set in `wrangler.jsonc`                  | storage reads only: a `/v1/sellers`, `/v1/models`, `/v1/models/catalog`, `/v1/uptime`, `/v1/versions`, `/v1/network`, `/v1/network/history` or `/v1/offers/history` cache miss, a stale health count |
| NodeId publish quota (stored in D1) | NodeId                                  | 10 accepted records per fixed UTC minute | accepted records only                                                                                                                                                                                |

- A Cloudflare limiter that refuses or fails gives `429 RATE_LIMITED` with
  `Retry-After: 60`. That `429` is `no-store` and never cached.
- Cloudflare counts rate limits per location, so the read cap is per location,
  not worldwide. Any well-formed cursor, `limit` or `model` misses the cache, so
  a few clients at one location can spend its budget; the other clients there
  then get `429` on uncached pages for up to 60 seconds while cached pages keep
  serving.
- The NodeId quota is shared across isolates and locations. Its counter advances
  atomically with the high-water mark; rejected, stale and concurrent duplicate
  records consume nothing, and delayed requests cannot move its window
  backwards.

## Caching

- **Public reads.** `/v1/sellers`, `/v1/models`, `/v1/models/catalog`,
  `/v1/uptime`, `/v1/versions`, `/v1/network`, `/v1/network/history`,
  `/v1/offers/history`, `/v1/identity/github/<NodeId>` and
  `/v1/profile/<NodeId>` keep `200` answers in the Workers Cache API
  (`caches.default`, per Cloudflare location) for 10 seconds, matching their
  `max-age`. Keys are normalized:
  - Seller pages use `cursor`, the effective `limit` (so `limit=5000` and
    `limit=200` share an entry), `model` and the optional `policy=1` and
    `transport` parameters, in that order.
  - Models use the route and the optional `transport` parameter.
  - The model catalog and network use the route alone.
  - uptime: `?node=<NodeId>`, however the query was spelled;
  - network history: `start`, `end` and `cuts`, as the only accepted spelling;
  - offer history: `?node=<NodeId>` or `?model=<model>`, then the effective
    `days`;
  - GitHub claims: the route and the NodeId. A claim's new state can therefore
    take up to 10 seconds to show at a location that cached the old one.
  - seller names: the route and the NodeId. A new or cleared name can take up to
    10 seconds to show at a location that cached the old answer; the CLI says so
    when it sets a name.

  Invalid queries are rejected before the cache. Errors and publishes are never
  cached. Cached answers get the same CORS, `noindex` and `nosniff` headers as
  fresh ones. A cache failure falls back to storage.
  `createDiscoveryIndex({ cache })` takes any object with `match(key)` and
  `put(key, response)`; without it there is no response cache.

- **Health.** Each isolate reuses its `records` count for 30 seconds and counts
  again after it accepts a publish. `publish` always reflects the current mode.

## Uptime

Public seller uptime comes only from records the index already verified. Each
UTC hour has one row per NodeId (`migrations/0004_uptime.sql`) with one bit per
five-minute slot in which the index accepted a signed presence from that NodeId,
by the index's own clock. Catalogs and withdrawals do not count.

`GET /v1/uptime?node=<64 lowercase hex>` answers:

```json
{
  "nodeId": "…",
  "firstSeenAt": 1762473600000,
  "lastSeenAt": 1763078400000,
  "slotMs": 300000,
  "windows": [
    { "days": 1, "seen": 286, "slots": 288, "ratio": 0.9931 },
    { "days": 7, "seen": 2001, "slots": 2016, "ratio": 0.9926 },
    { "days": 30, "seen": 2002, "slots": 2017, "ratio": 0.9926 }
  ],
  "generatedAt": 1763078400000
}
```

- `firstSeenAt` is the earliest presence recorded for the NodeId. A separate row
  per NodeId (`discovery_uptime_nodes`) outlives the hourly rows, so a seller
  back after a long absence is not reported as new, and the absence counts in
  every window.
- `lastSeenAt` is the last recorded presence at five-minute resolution, or
  `null` when none falls within the last 30 days.
- `seen` counts slots with a presence; `slots` counts the window's slots up to
  and including the current one. A full day is 288 slots, so a seller online all
  day reports `1`. A window starts no earlier than `firstSeenAt`.
- A NodeId never seen is `404 NOT_FOUND`. A malformed or repeated `node`, or any
  other parameter, is `400 INVALID_QUERY`.

Uptime says a seller was reachable through the index; it doesn't say its answers
were correct or fast, and it doesn't measure direct or relay transport quality.

Implementation rules:

- Permanent uptime identities share the `maxNodes` capacity. At capacity,
  existing identities keep their history; new identities are left out of uptime
  (`404`) while their publication still succeeds. The capacity check and the
  first-sighting and hourly writes are one D1 transaction.
- Each app instance reserves a NodeId's slot before storage work, so concurrent
  refreshes share the pending write, and writes a NodeId at most once per slot.
  The write is an idempotent bitwise OR.
- Uptime is best effort: a failed write still accepts the presence and releases
  the reservation, so a later presence can retry that slot. A failing uptime
  table never blocks a publish or a new NodeId.
- Reports read only the last 30 days, but rows are kept for
  `UPTIME.retentionDays` (about ten years) as network history. Older rows are
  pruned at most once an hour per app instance, on the next accepted presence.

Kept rows grow the shared D1 database by about 160 bytes per NodeId and hour, or
about 1.4 MB per always-online NodeId per year. At 1,000 online sellers that is
about 1.4 GB a year against the 10 GB D1 limit, and a full database fails every
write, publishes included. Before the database nears the limit, roll old hours
into daily rows or move history to its own database.

## Network

`GET /v1/network` lists every seller the index knows, so anyone can count the
network's online, offline and unpublished sellers. It takes no parameters (any
is `400 INVALID_QUERY`):

```json
{
  "counts": { "total": 3, "online": 1, "offline": 1, "unpublished": 1 },
  "nodes": [
    {
      "nodeId": "…",
      "state": "online",
      "firstSeenAt": 1762473600000,
      "lastSeenAt": 1763078400000,
      "models": ["qwen3-0.6b"],
      "github": {
        "account": "octo-cat",
        "gist": "0123456789abcdef0123456789abcdef"
      },
      "name": "Ada Lovelace"
    },
    {
      "nodeId": "…",
      "state": "offline",
      "firstSeenAt": 1762473600000,
      "lastSeenAt": 1762990000000,
      "models": [],
      "github": null,
      "name": null
    },
    {
      "nodeId": "…",
      "state": "unpublished",
      "firstSeenAt": null,
      "lastSeenAt": null,
      "models": [],
      "github": null,
      "name": null
    }
  ],
  "truncated": false,
  "generatedAt": 1763078400000
}
```

- **Who is listed.** Every active registration, and every NodeId the index
  accepted a presence from within the last 30 days (allowlisted or, in open
  mode, any publisher). Registered NodeIds are already public on chain, where
  the 8004 registry binds each one to its owner, so they are listed before they
  publish. A revoked NodeId is listed only while it is online, exactly as
  `/v1/sellers` lists it. The allowlist itself is not exposed: an allowlisted
  NodeId appears only once it publishes. Unpublishing does not remove a seller
  from this list: a registered one stays listed, and any other until 30 days
  after its last presence.
- **`state`.** A seller is `online` when a live presence references its live,
  non-withdrawn catalog, as in `/v1/sellers?model=<id>&transport=auto`. A seller
  is `unpublished` if the index has never seen it or its stored catalog is
  withdrawn. The index retains a withdrawn catalog until it expires, at most one
  catalog lifetime. A previously seen seller without a live presence then shows
  as `offline`.
- **Fields.** `firstSeenAt` and `lastSeenAt` are the [uptime](#uptime) sightings
  (`lastSeenAt` is `null` when none falls within the last 30 days). `models`
  lists the catalog's model ids while `online`, and is empty otherwise. `github`
  is `{ account, gist }` when the seller's [GitHub claim](#github-claims) is
  `verified`, so a client can link the proof gist, and `null` otherwise; a
  `pending` or `lost` claim is read only through
  `GET /v1/identity/github/<NodeId>`. If the claims read fails (for example
  before migration `0007` is applied), every `github` is `null`, `truncated` is
  `true` and the route still answers. `name` is the seller's
  [display name](#seller-names), or `null` when it has none; it is self-chosen
  and never verified. Names are read only for the NodeIds the page lists that
  the index still knows (an active registration or a stored catalog, the same
  rule as `GET /v1/profile/<NodeId>`); a seller listed only from its sightings
  shows `name: null`. If the names read fails (for example before migration
  `0009` is applied), every `name` is `null`, `truncated` is `true` and the
  route still answers. No owner, contact, country or IP is returned.
- **Order and size.** Online first, then by `lastSeenAt` (latest first), then by
  NodeId. `counts` cover every listed seller. The `nodes` list stops before the
  answer would exceed 1 MiB.
- **Bounds.** Each source (active and revoked registrations, sightings, stored
  catalogs, verified GitHub claims) is read up to `maxNodes` rows by NodeId, and
  online models up to 20,000 rows. `truncated` is `true` when the list stopped
  at the size limit or a source filled its cap, so sellers, counts or models may
  be incomplete.
- **Cost.** One cache miss reads each source once. A NodeId's last sighting is
  its newest hourly uptime row, one primary-key lookup per tracked NodeId.
- In open mode (`DISCOVERY_PUBLISH_ALLOWLIST="*"`) anyone can add entries by
  publishing from new NodeIds, as with uptime; the caps bound them, but the
  public counts are not Sybil resistant.

## Model catalog

`GET /v1/models/catalog` takes no parameters and returns the default
`/v1/models` list (at most 500 models) with four more fields per model.

```json
{
  "models": [
    {
      "id": "qwen3-0.6b",
      "sellers": 2,
      "family": "qwen",
      "lab": "Alibaba · Qwen",
      "source": "registry",
      "categories": ["general", "reasoning"]
    }
  ],
  "generatedAt": 1764028800000
}
```

Without a registry entry, `family`, `lab` and `source` are read from the model
id itself (`@gyblos/protocol/model-family`), never from a seller's claim; rules
ignore case, and are never `null`. A known publisher (`meta-llama/Llama-3.1-8B`)
decides the family (`google/gemma-…` is `gemma`); otherwise the name does, with
or without a publisher (`unsloth/Qwen3-8B` and `qwen3-0.6b` are `qwen`). Those
carry `source: "rules"`. An id no rule knows has `family: "other"`, its
publisher as written as `lab` (`acme/foo-7b` gives `acme`, a bare id `Unknown`)
and `source: "fallback"`. `/v1/models` keeps its two fields, because released
buyers reject extra keys there.

A model with an entry in the operator's registry (`discovery_model_registry`)
takes its `family`, `lab` and `categories` from that entry instead, with
`source: "registry"`. Without one, `categories` is `[]`. Categories come from
one fixed list (`MODEL_CATEGORIES` in `@gyblos/protocol/constants`): `general`,
`coding`, `agentic`, `reasoning`, `classification`, `extraction`, `embedding`,
`reranking`, `vision`, `speech-to-text`, `text-to-speech`, `translation`,
`moderation`, `image-generation`, `image-editing`, `image-upscaling`,
`video-generation`, `audio-generation` and `document-understanding`. They
describe the model, not a seller's offer: modalities, context, quantization and
price stay with each offer. A cache miss reads the registry rows of the listed
models once, by exact id (case matters, unlike the rules), so an edit shows
after the response cache expires (up to 10 seconds per location). A registry
that cannot be read (for example before migration `0012` is applied) or a stored
row outside the taxonomy never fails the route: those models fall back to the
rules with `categories: []`.

### Model registry

`pnpm index:models [--remote]`
(`apps/discovery-index/scripts/model-registry.ts`) lists the registry by model
id (columns `model`, `family`, `lab`, `categories`, `updatedAt`; it stops at
1,000 rows and says so).
`pnpm index:models --set <model> --family <family> --lab <lab> --categories <a,b> --local|--remote`
adds or replaces an entry: the model is a protocol identifier (at most 128
characters), `family` is one of the rule families or `other`, `lab` has 1 to 64
characters with no surrounding spaces or control characters, and at least one
category is required, each in the list above (spaces after commas are ignored,
duplicates dropped). `pnpm index:models --remove <model> --local|--remote`
deletes one. Like the other operator scripts, it compiles its SQL with Drizzle
and runs it through Wrangler; the index has no admin route.

`pnpm index:models --unclassified [--remote]` is the check for new models: it
lists every model offered now (a live catalog with a matching live presence, not
withdrawn; up to 1,000, and it says when it stops there) that has no valid
registry entry, and exits with code 1 while any remain, so it can run on a
schedule. A usage error or a failed D1 call exits with code 2, so a schedule can
tell the two apart. A model the rules recognize still counts until it has an
entry, because only the registry carries categories.

## Network history

`GET /v1/network/history?start=<ms>&end=<ms>[&cuts=<ms>,<ms>…]` gives, for a
window of whole hours split at the given cuts, how many sellers were online on
average and at peak in each bucket, oldest first, so a client can ask for days
that start at its own midnight:

```json
{
  "start": 1795478400000,
  "end": 1795564800000,
  "slotMs": 300000,
  "history": [
    {
      "start": 1795478400000,
      "end": 1795564800000,
      "state": "final",
      "averageOnline": 1.9861,
      "peak": 2,
      "nodeSlots": 572,
      "coveredSlots": 288,
      "expectedSlots": 288
    }
  ],
  "generatedAt": 1795600000000
}
```

- Every instant is a multiple of one hour (`3600000`), written without leading
  zeros, and the parameters come in exactly that order; points are strictly
  increasing, `end` is at most the end of the current hour (`end - 1h < now`),
  `start` is at most 92 days before that, and there are at most 100 buckets (99
  cuts). Anything else, including a request without a window or with a `days`
  parameter, is `400 INVALID_QUERY`.
- **UTC days.** For the last N UTC days (N at most 91), set `end` to the current
  time rounded up to a whole hour (`ceil(now / 3600000) × 3600000`), `start` to
  the UTC midnight N−1 days before the last UTC midnight before `end`, and
  `cuts` to every UTC midnight after `start` and before `end`: each bucket is
  one UTC day, the last one today so far (at exactly midnight, `end` is that
  midnight and the last bucket is yesterday).
- It is read from the [uptime](#uptime) rows, so it counts NodeIds with an
  accepted presence in each five-minute slot. That is close to, but not the same
  as, the online rule of `/v1/network`, which also needs a current catalog.
- `nodeSlots` is the sum over the bucket's slots of the NodeIds seen in each;
  `averageOnline` is `nodeSlots / expectedSlots`, rounded to four decimals, and
  `peak` is the most NodeIds seen in one slot. `expectedSlots` counts the
  bucket's slots up to the current one, included.
- `state` is `final` for a bucket that ended at least 15 minutes ago, `partial`
  for one still running or settling, and `pending` when any of its hours is
  neither summarized nor counted live (every number but `expectedSlots` is
  `null`).
- `coveredSlots` counts the slots vouched for by the ten-minute cron, which
  writes a heartbeat (`discovery_index_heartbeat`, one row per hour with one bit
  per slot) for its own slot and the one before. It shows that the scheduled run
  happened, not that every request was served. An empty covered slot is a zero;
  an uncovered one is unknown. Hours before the heartbeat was deployed have
  `coveredSlots: 0`.
- **Hourly summary.** Each cron run, after its heartbeat, summarizes the newest
  run of missing settled hours of the last 92 days, up to 96 of them, into
  `discovery_network_hours` (one row per hour), so on schedule it reads and
  writes one hour. An hour is summarized by the first run at least 15 minutes
  after it ends, which is the :20 run on schedule; the :00 run already vouches
  for the hour's last slot, so a run up to 15 minutes late still lands before
  the summary, which is final. After a deploy, the 92 days fill in within about
  four hours.
- **Live hours.** The hours at the end of a window that have no summary yet, at
  most 24, are counted live: on schedule, the current hour (when the window
  reaches it) and the one before it until the :20 run, and more when the cron is
  late, so a stalled cron does not blank the current day. Any other hour without
  a summary makes its bucket `pending`.
- Failures log only the static codes `DISCOVERY_HEARTBEAT_FAILED` or
  `DISCOVERY_NETWORK_ROLLUP_FAILED` (once per failed hourly summary). Heartbeat
  and summary rows are pruned with the uptime rows, after them, so a missing
  table never stops uptime pruning.
- **Cost.** One cache miss reads at most 2,208 hourly rows, plus the uptime rows
  (one per NodeId and hour seen) and heartbeat rows of at most 24 hours, usually
  one or two. A cron run reads the hourly rows of the last 92 days and the
  uptime and heartbeat rows of the hours it summarizes.

## Live offer limits and campaign eligibility

Request the [seller policy declaration](#seller-policy-declarations) to read the
shared generation limit, effective per-model limits and welcome-credit
eligibility. The [seller configuration](configuration.md#seller-limits)
determines these ceilings. An offer can still be busy or have exhausted its
private daily budget.

The signed catalog and price history carry the regular input and output rates. A
[negotiated cache rate](payment-sessions.md#cache-reads) belongs to a signed
quote. The index receives neither that rate nor per-request usage counts.
Changing only a policy declaration or a negotiated cache rate leaves the public
price history period open.

## Offer history

The index keeps every catalog it accepts as a validity period, so a seller's
past prices stay traceable after it republishes, withdraws or leaves.

- **Periods.** The first accepted catalog of a NodeId opens a period. A later
  catalog with the same models, prices and owner, accepted before the open one
  expires, extends it (`lastSequence`, `lastPublishedAt`, `expiresAt`). Any
  other catalog closes it with `endReason: "replaced"` at the index's clock and
  opens a new one; a catalog that arrives after the open one expired closes it
  with `"expired"` at its expiry. A withdrawal closes it with `"withdrawn"`. A
  presence never touches the history: a catalog counts from the moment it is
  accepted, so during a [renewal](#security-model-and-limits) the history can
  already show a price that the list does not. Times follow the index's clock
  but never move backwards for one NodeId: a period ends no earlier than its
  last renewal, and the next one starts no earlier than that end, and neither
  passes the signed `expiresAt`.
- **Writes.** The period and its offers are written in the publish batch, under
  the same high-water guard as the record, so a replayed or rejected record
  writes nothing, and neither does a second copy of an accepted record. Offers
  are stored once per distinct content (a SHA-256 of the catalog's `models`
  sorted by model, variant and quantization, so reordering them renews the
  period), one row per offer with its exact atomic prices, `unit`, network and
  asset. A renewal checks one offer key and the open period and updates only the
  period; a change also writes the new content's offer rows, all of them even
  when one price changed.
- **Retention.** Periods and their offers are kept for about ten years after
  they end (`OFFER_HISTORY.retentionDays`, the same as uptime), then dropped
  with the other expired rows; offer rows go once no kept period uses them.
- **History starts at the deploy.** Earlier catalogs were overwritten and are
  unknown. Sellers republish at least every 10 minutes, so every listed seller
  has a period within 10 minutes of the deploy.

`GET /v1/offers/history?node=<NodeId>` or `?model=<model>` (exactly one), with
an optional `days` from 1 to 92 (default 30), returns the periods that were
still valid during the last `days`, newest first:

```json
{
  "node": "<NodeId>",
  "days": 30,
  "from": 1797408001000,
  "periods": [
    {
      "nodeId": "<NodeId>",
      "owner": "<owner address>",
      "firstSequence": 12,
      "lastSequence": 40,
      "startedAt": 1799990000000,
      "lastPublishedAt": 1799999000000,
      "expiresAt": 1800000200000,
      "endedAt": null,
      "endReason": null,
      "offers": [
        {
          "modelId": "qwen3-0.6b",
          "variant": null,
          "quantization": "Q4_K_M",
          "contextTokens": 2048,
          "reasoning": ["off"],
          "pricing": {
            "inputAtomicPerMtok": "0",
            "outputAtomicPerMtok": "2",
            "unit": "million-tokens",
            "network": "<CAIP-2 network>",
            "asset": "<mint>"
          }
        }
      ]
    }
  ],
  "truncated": false,
  "generatedAt": 1800000001000
}
```

- A model query returns the periods of every seller that listed the model, with
  only that model's offers.
- An open period whose `expiresAt` has passed means the seller stopped
  republishing without a withdrawal.
- At most 50 periods per answer, and never more than the 1 MiB response cap;
  `truncated` says more existed. A missing, repeated or unknown parameter, or a
  `days` outside 1 to 92, answers `400 INVALID_QUERY`.

## GitHub claims

A seller can show which GitHub account runs it. The binding has two halves:

1. a claim signed by the node key: "my GitHub account is `account`, and gist
   `gist` proves it" (the [identity claim](identity.md#github-account-claim) in
   `@gyblos/protocol/identity-claim`);
2. a gist owned by that account with a file named `gyblos-proof.txt` that
   contains, on a line of its own, `gyblos-node=<NodeId>`.

An unlisted (secret) gist is accepted by design: GitHub serves its raw file the
same way, and the index publishes the gist id, so the proof is public either
way.

The claim is a separate message. It is never part of a public record, so record
parsers and older nodes are unaffected. The index checks its signature on
submission but does not keep or serve it: anyone can re-check the gist half from
the published account and gist, not the signature half.

**Trust only `verified`.** A client must treat an account as proven only when
`state === 'verified'`. `pending` and `lost` accounts are unproven claims by the
node. A verified claim proves that the GitHub account and the node key agreed at
the last check; it says nothing about the code the seller runs, the quality of
its answers or who controls the account later.

**Ownership check.** The index reads
`https://gist.githubusercontent.com/<account>/<gist>/raw/gyblos-proof.txt` (only
that file, so a gist with several files works). GitHub answers that URL only
when `<account>` owns the gist; for any other account name it answers `404`. The
account name is matched case-insensitively, and claims carry it lowercase. The
index therefore needs no GitHub API call or token. It follows no redirect, waits
at most 3 seconds and reads at most the first 16 KiB; a line cut at that bound
never counts.

### Submitting a claim

`POST /v1/identity/github` takes `{"claim":{…},"signature":"<128 hex>"}` (JSON,
at most 1024 bytes). The index checks, in this order:

1. Per-IP and publish rate limits (`429 RATE_LIMITED`), then content type, size
   (`413 PAYLOAD_TOO_LARGE`) and the strict claim shape (`400 INVALID_CLAIM`).
2. The node signature over the claim (`400 INVALID_SIGNATURE`).
3. `issuedAt`: at most 5 seconds ahead of the index's clock
   (`400 INVALID_CLAIM`) and at most 60 seconds old (`409 STALE_CLAIM`).
4. `issuedAt` must be newer than the stored claim's or cancel's
   (`409 STALE_CLAIM`), so a signed claim cannot be replayed.
5. A new binding needs a seller the index knows: an active registration or a
   stored catalog. Any other is `403 UNKNOWN_NODE`. A cancel does not, so a
   NodeId the index no longer knows can still withdraw its claim.

A cancel (`account` and `gist` both `null`) replaces the claim with a tombstone
that keeps only the NodeId, `issuedAt` and `last_fetch_at`, and answers
`200 {"ok":true,"state":null,"reason":null}`. A cancel from a NodeId with
nothing stored that the index does not know writes nothing. Any other claim is
stored and its gist checked at once:
`200 {"ok":true,"state":"verified","reason":null}`. The answer's `reason` is the
stored one after the check (see [States](#states)). Re-posting the same account
and gist keeps the stored state; a new account or gist starts over as `pending`.

POSTs fetch a NodeId's gist at most once a minute. The slot is reserved
atomically in storage (`last_fetch_at`, kept across claims and cancels), because
the index's rate-limit bindings count per IP, not per NodeId, and the publish
quota belongs to records. A claim posted inside that minute is stored without a
check and answers
`200 {"ok":true,"state":"<stored>","reason":"CHECK_DEFERRED","retryAfter":<seconds>}`.
`retryAfter` is when a new POST may fetch again; the stored claim is also due
for the next scheduled run, at most 10 minutes later.

Without the claims store or fetcher (no D1 binding) both claim routes answer
`503 DISCOVERY_UNAVAILABLE`.

### States

| Check outcome                                                        | Outcome code         | New state                                                     |
| -------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------- |
| Proof line found                                                     | none                 | `verified`; `verifiedAt` is set when a verified streak begins |
| Any status but `200`, `403`, `429`, `451` or `5xx`, redirects too    | `GIST_NOT_FOUND`     | `lost` if this binding was ever verified, else `pending`      |
| `200` without the proof line                                         | `NODE_ID_MISSING`    | `lost` if this binding was ever verified, else `pending`      |
| `403`, `429`, `451`, `5xx`, a timeout or a network error (an outage) | `GITHUB_UNAVAILABLE` | Unchanged; `checkedAt` moves                                  |

A redirect, such as the one a renamed account leaves, counts as not found, so
the claim turns `lost`. `403` and `429` are GitHub limiting the index, and `451`
is a legal block that may apply only where the request ran, so all three are
outages rather than evidence.

The stored `reason`, which the GET and POST answers carry, follows the state: it
is `null` while `verified` (an outage never shows a reason on a verified claim);
`GIST_NOT_FOUND` or `NODE_ID_MISSING` after a conclusive miss; and
`GITHUB_UNAVAILABLE` only when an outage hits a `pending` claim. A `lost` claim
keeps its miss reason through an outage. A check records only onto the claim it
started for. A conclusive result is written only while no other conclusive
result landed since the row it was computed from (an internal `verdict_at`
version that inconclusive checks never change), so a result from an older
snapshot never replaces a newer one and an earlier timeout never blocks it; an
inconclusive result only moves `checkedAt` forward (and sets the pending
reason), never the state or `verifiedAt`.

### Reading a claim

`GET /v1/identity/github/<NodeId>` (lowercase NodeId, no query string; anything
else is `400 INVALID_QUERY`) answers:

```json
{
  "nodeId": "…",
  "account": "octo-cat",
  "gist": "0123456789abcdef0123456789abcdef",
  "state": "verified",
  "reason": null,
  "checkedAt": 1763078400000,
  "verifiedAt": 1763078400000,
  "issuedAt": 1763078399000,
  "signature": "…"
}
```

`checkedAt` is the last check attempt, including one where GitHub did not
answer; `verifiedAt` is when the latest verified run began; it is kept after the
claim turns `lost` and is `null` if the claim was never verified.

`issuedAt` and `signature` are the stored claim's time and the node's hex
Ed25519 signature over it, so anyone can rebuild the `IdentityClaimV1`
(`schemaVersion` 1, `kind` `github`, with `nodeId`, `account`, `gist` and
`issuedAt` from this answer) and check it, wrapped as `{ claim, signature }`,
with `verifyIdentityClaim` instead of trusting the index. The index serves a
signature only after checking it against the served claim; `signature` is `null`
otherwise: a claim stored before migration `0008_claim_signature`, or one a
Worker from before that migration rewrote after a rollback. The seller's next
claim fills it, and a cancel written by such a Worker still reads as cancelled.

A NodeId without a claim, or whose claim was cancelled, is `404 NOT_FOUND`.
`/v1/network` carries the account and gist of every verified claim
([Network](#network)).

### Recheck

The Worker's cron trigger (`*/10 * * * *` in `wrangler.jsonc`) runs one bounded
batch: at most 25 claims whose next check is due, earliest first, one gist at a
time. A check schedules the next one 6 hours later. A claim still `pending` and
never verified 7 days after its `issuedAt` is no longer scheduled; it stays
readable, and a new POST (a newer `issuedAt`) checks it again. A storage
failure, such as a missing table, ends the run and logs the single static line
`DISCOVERY_GITHUB_RECHECK_FAILED` (no request, IP or claim data); every write is
conditional, so nothing stored is lost. A malformed row is unscheduled and
skipped, so it never blocks the batch.

### Operator view

`pnpm index:github-claims [--state pending|verified|lost] [--remote]`
(`apps/discovery-index/scripts/github-claims.ts`) lists claims, without
tombstones: NodeId, account, gist, state, reason, `issuedAt` and `checkedAt`,
newest first within each state, at most 1000 rows. It is read-only and runs
`wrangler d1 execute --json` (through npm's npx script under the same Node.js,
so it works the same on Windows, macOS and Linux; on macOS and Linux without npm
beside Node.js it uses `npx` on `PATH`, still without a shell; a failed launch
or run reports a static error, never the command line or its SQL, while
Wrangler's own messages still reach the terminal and may quote the statement)
against the local database, or the remote one with `--remote` (a maintainer
action).

### What is stored

Table `discovery_github_claims` (migration `0007_github_claims.sql`), one row
per NodeId: `node_id`, `account`, `gist`, `issued_at`, `state` (`pending`,
`verified` or `lost`), `reason`, `checked_at`, `verdict_at`, `verified_at`,
`last_fetch_at` and `next_check_at` (indexed). A tombstone keeps `node_id`,
`issued_at` and `last_fetch_at`, with every other column `NULL`. The signature
is checked and not kept. No IP or request data is stored or logged.

## Seller names

A seller may choose a public display name with `gyblos seller name "<name>"`
([running-a-node.md](running-a-node.md#seller-display-name)). The name is not
verified and not unique: any seller can pick any name the rule allows, including
another seller's. Only a `verified` [GitHub claim](#github-claims) says who runs
a seller, so a client must never show a name as verified or give it a check
mark. The name is a separate node-signed message (the
[profile claim](../packages/protocol/SPEC.md#profile-claim-v1) in
`@gyblos/protocol/profile-claim`); it is never part of a public record or offer,
so buyers and older nodes are unaffected.

The rule (`parseSellerName`, shared by the CLI, the index and the client) is
defined in the [profile claim](../packages/protocol/SPEC.md#profile-claim-v1).
In short: NFKC, typographic apostrophes made straight, spaces collapsed and
trimmed, 1 to 32 characters of letters, numbers, spaces and `-`, `_`, `.`, `'`,
with at least one letter or number. Accents and other combining marks are
allowed after a letter (at most 3 in a row), so names in Devanagari, Thai,
Arabic with harakat or Hebrew with niqqud can be spelled, but enclosing, overlay
and other decorative marks are not. Letters and non-ASCII digits must come from
the widely used scripts of UTS #31 and share one script, or mix Latin with Han
and Japanese kana, Korean Hangul or Bopomofo, so look-alike letters from another
script (Cyrillic, Greek, Lisu, Cherokee, Coptic) cannot be mixed in. Controls,
format and bidi characters, joiners (ZWNJ, ZWJ), invisible characters, emoji,
symbols (so no `✓` or `✅`), the middle dots `·` and `・`, modifier letters,
small capitals and check-like letters are refused, and so is any name whose
skeleton (case, separators, look-alike letters and digits ignored) contains
`gyblos`, `verified`, `verificado`, `official` or `oficial`.

`POST /v1/profile` takes
`{"claim":{"schemaVersion":1,"nodeId":"…","name":"…","issuedAt":…},"signature":"<128 hex>"}`
(JSON, at most 1024 bytes). It is checked like a
[GitHub claim](#submitting-a-claim), with the same codes: rate limits
(`429 RATE_LIMITED`), content type, size (`413 PAYLOAD_TOO_LARGE`) and the
strict claim shape, including a name already in the rule's form
(`400 INVALID_CLAIM`); the node signature (`400 INVALID_SIGNATURE`); `issuedAt`
at most 5 seconds ahead (`400 INVALID_CLAIM`), at most 60 seconds old and newer
than the stored name or clear (`409 STALE_CLAIM`); and, to set a name, a seller
the index knows (an active registration or a stored catalog; otherwise
`403 UNKNOWN_NODE`). A NodeId whose name an operator holds (see
[Removing a name](#removing-a-name)) gets `403 PROFILE_HELD`. It answers
`200 {"ok":true,"name":"Ada Lovelace"}`.

A clear (`"name": null`) replaces the name with a tombstone that keeps only the
NodeId and `issuedAt`, so an older signed name cannot be replayed, and answers
`200 {"ok":true,"name":null}`. Like a GitHub cancel, it needs no known seller,
and from a NodeId with nothing stored that the index does not know it writes
nothing. A clear from a NodeId whose name is held answers the same and changes
nothing.

`GET /v1/profile/<NodeId>` (lowercase NodeId, no query string; anything else is
`400 INVALID_QUERY`) answers
`{"nodeId":"…","name":"Ada Lovelace","issuedAt":1763078399000,"signature":"…"}`,
so anyone can rebuild the `ProfileClaimV1` and check it with
`verifyProfileClaim`. A NodeId without a name, whose name was cleared, or that
the index no longer knows (no active registration and no stored catalog, for
example after a revocation) is `404 NO_PROFILE`, a code an index without this
route never sends (its unknown routes answer `404 NOT_FOUND`). A NodeId whose
name an operator holds is `403 PROFILE_HELD`. `/v1/network` carries each
seller's `name` ([Network](#network)). Without the profile store (no D1 binding)
both routes answer `503 DISCOVERY_UNAVAILABLE`.

### Removing a name

`pnpm index:seller-profiles [--remote]`
(`apps/discovery-index/scripts/seller-profiles.ts`) lists stored names and held
NodeIds: NodeId, name, whether it is held and `issuedAt`, newest first, at most
1,000 rows; when it reaches that bound it says so. It reads the local database,
or the remote one with `--remote`.

`pnpm index:seller-profiles --hold <NodeId> --local|--remote` removes that
seller's name and keeps a held tombstone: the index then answers its GET with
`403 PROFILE_HELD` and refuses the seller's new names with the same code until
`pnpm index:seller-profiles --release <NodeId> --local|--remote`, which keeps
the tombstone's `issuedAt` so an older signed name still cannot be replayed.
Writes need an explicit `--local` or `--remote` (a maintainer action), and the
command prints which database it changed. It runs `wrangler d1 execute` like
`pnpm index:github-claims`.

### Stored names

Table `discovery_seller_profiles` (migration `0009_seller_profiles.sql`), one
row per NodeId: `node_id`, `name`, `issued_at`, `signature` and `held`; a
tombstone has `name` and `signature` `NULL`, and a held one has `held` 1. A
stored name outside the rule fails closed (`503`). No IP or request data is
stored or logged.

## Storage

- `src/storage.ts` defines the storage contract and an in-memory adapter for
  tests and local runs. `src/storage-d1.ts` is the D1 adapter, using Drizzle ORM
  (pinned in the app manifest).
- `src/schema.ts` declares every table, column, key, secondary index and check
  constraint, including registrations and uptime. Schema changes start there,
  and the migration is generated from it (see the migrations below); tests check
  its metadata against the migrations.
- `storage-queries.ts`, `storage-writes.ts`, `storage-renewals.ts`,
  `registration-queries.ts`, `uptime-d1.ts`, `github-claim-store-d1.ts`,
  `profile-store-d1.ts` and `model-registry-d1.ts` build every query through
  Drizzle. `d1-client.ts` binds the index schema to the shared Worker D1 client
  (`packages/worker/src/d1.ts`), which runs only ORM-generated statements and
  native transactional batches. The admin script uses the same schema and
  mutation builders, rendered through Drizzle's SQLite dialect because the
  Wrangler CLI takes SQL rather than bind parameters.
- A publish is one D1 batch (one transaction) that admits the high-water mark
  and NodeId quota together before writing the record. A failed batch rolls both
  back.
- Migration `0017_seller_https_routes` adds the separate proof and its sequence
  to the presence table. A null `https_sequence` selects Iroh. A positive value
  records HTTPS alone and a negative value records both transports. A proof is
  current only when the absolute value equals the strictly positive v2 presence
  sequence. This keeps transport filtering in the covering index and prevents an
  older writer that only updates the presence from reviving a stale route. Older
  readers that check equality still list dual sellers over Iroh. The signed v2
  sequence itself always remains positive.
- Listing is two-phase. A `page` CTE walks `discovery_catalog_models_by_model`
  in NodeId order from the cursor (no sort) and filters and limits only keys,
  digests, sequences and times from covering indexes, then reads the signed JSON
  of the page rows by primary key, at most `limit + 1` catalog and presence
  blobs. The cursor is the last NodeId of the page.
- Writes update in place: catalog, presence and withdrawal rows are upserted
  under the high-water guard, and a catalog republish writes only the model ids
  that changed. The model ids are one bound JSON value, so their number does not
  count toward
  [D1's limit of 100](https://developers.cloudflare.com/d1/platform/limits/).
  Offer history rows come from the catalog JSON through `json_each`, one bound
  value for up to 64 offers.

The only handwritten SQL expressions live in `src/sqlite-expressions.ts`:

| Expression                | Why Drizzle can't express it                                                                                                                                                                                                                   |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `excluded.seller_policy`  | No builder for the incoming row. The upsert reuses the single bound proof or clears it with the incoming `NULL` on a legacy publication.                                                                                                       |
| `INDEXED BY`              | No index-hint builder. Without it SQLite reads tables holding signed JSON before pagination; a key-only `EXPLAIN` test pins it.                                                                                                                |
| `(VALUES (1))`            | The select builder needs a `FROM`; initial admission must still check capacity and references atomically on empty tables.                                                                                                                      |
| Two-argument `min`/`max`  | Drizzle's versions are aggregates; retention, quota windows and uptime sightings need the scalar form inside atomic updates.                                                                                                                   |
| `coalesce`                | No builder; an inconclusive GitHub check moves `checked_at` forward from `NULL`, and a new offer period starts after the last.                                                                                                                 |
| `CASE`                    | No conditional builder; quota resets, uptime admission and closing an expired offer period use it atomically.                                                                                                                                  |
| `length`                  | No scalar builder; the schema keeps the database text-length checks.                                                                                                                                                                           |
| Bitwise OR                | No bitwise builder; concurrent uptime observations combine slot bits in one write.                                                                                                                                                             |
| `json_each`               | No builder; the network read matches names to the NodeIds it lists, the catalog reads registry rows for up to 500 ids in one bound value, offer history rows come from one catalog JSON value, and a renewed catalog's model ids from another. |
| `json_valid`, `json_type` | No builder; the registry checks that its stored categories are a JSON array.                                                                                                                                                                   |
| `json_extract`, `cast`    | No builder; each offer row's fields and position are read from that catalog JSON value inside the guarded insert.                                                                                                                              |
| `NULL` select item        | The insert-select of a new offer period must name its still-empty end columns.                                                                                                                                                                 |
| Scalar subquery           | No correlated subquery in a SELECT list; the network read takes each NodeId's newest uptime row by primary key.                                                                                                                                |

Migrations, applied in order:

| Migration                      | Change                                                                                                     |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `0001_discovery_index.sql`     | Record tables and their indexes.                                                                           |
| `0002_listing_indexes.sql`     | Covering listing indexes (index-only; listing answers `503` without them).                                 |
| `0003_registrations.sql`       | Registration tables.                                                                                       |
| `0004_uptime.sql`              | Uptime tables.                                                                                             |
| `0005_node_publish_quota.sql`  | The NodeId publish window and counter (publishing answers `503` without it).                               |
| `0006_presence_version.sql`    | Current presence release and attested sequence. Apply before rolling out the new index.                    |
| `0007_github_claims.sql`       | Seller GitHub claims. Apply before deploying the claim routes and the cron trigger.                        |
| `0008_claim_signature.sql`     | The node signature of each GitHub claim, served by its GET route.                                          |
| `0009_seller_profiles.sql`     | Seller display names. Apply before deploying the profile routes.                                           |
| `0010_offer_history.sql`       | Offer history. Apply before deploying it, or catalog publishes fail with `503`.                            |
| `0011_network_history.sql`     | The index heartbeat and daily network summaries. Apply before deploying network history.                   |
| `0012_model_registry.sql`      | The model registry. Without it the catalog answers from the rules alone.                                   |
| `0013_network_hours.sql`       | Hourly network summaries. Apply before deploying network history windows.                                  |
| `0014_drop_network_days.sql`   | Drops the daily network summaries. Apply only after deploying the Worker without them.                     |
| `0015_open-registrations.sql`  | Drops the obsolete per-registration invite hash. Apply right after deploying the open-registration Worker. |
| `0016_seller_policy.sql`       | Optional catalog-bound policy proof. Apply before deploying the updated index.                             |
| `0017_seller_https_routes.sql` | Seller HTTPS routes. Apply before deploying the updated index.                                             |
| `0017_catalog_renewals.sql`    | Catalogs that wait for their presence. Apply before deploying the updated index, or every publish fails.   |

Two migrations share the prefix `0017` because each was applied to a remote
database under that name before the branches met. They touch different tables
and can run in either order. Do not rename either file: D1 tracks migrations by
file name, so a renamed one would run again and fail. The next one is `0019`.
The [D1 upgrade check](gateway.md#d1-upgrade-checks) accepts them in either
order.

Migrations are generated with drizzle-kit from `src/schema.ts`
(`pnpm index:db:generate --name <change>`, configured in
`apps/discovery-index/drizzle.config.ts`); never write migration SQL by hand.
`0001`–`0007` were written by hand before drizzle-kit, are applied in production
and stay byte-for-byte unchanged. `migrations/meta/` holds drizzle-kit's journal
and snapshots. Its baseline, `0007_snapshot.json`, describes the schema after
`0007` and its journal entry names `0007_github_claims`; generated files start
at `0008`, and each new one takes the next number in the journal. Wrangler
applies `.sql` files only, records them by file name, and therefore applies only
the new ones.

Drizzle cannot declare the tables' `WITHOUT ROWID` layout, so tables created by
generated migrations are ordinary rowid tables. A change SQLite cannot make with
`ALTER TABLE` (for example making a column nullable) makes drizzle-kit rebuild a
baseline table as a rowid table; a test rejects that, and such a change needs a
founder decision first. Never run drizzle-kit `push`, `pull` or `introspect`
against the D1 database: they would rebuild every table the same way (the config
has no credentials). A data-only change (`UPDATE`, `DELETE`, backfill) is the
one exception to generated SQL:
`pnpm index:db:generate --custom --name <change>` creates the journaled file,
whose body holds only reviewed data statements.

Apply a migration before deploying code that needs it, and apply it to the
remote database only with founder approval. Each migration adds tables, columns
(with defaults) or indexes, except that `0002` also drops one unused index,
`0014` drops the `discovery_network_days` table and `0015` drops
`discovery_registrations.invite_hash`. For additions, the running version keeps
working while a migration applies, and a code rollback leaves the additions
unused. Never edit an applied migration.

`0014` goes the other way: first deploy the Worker that no longer reads or
writes `discovery_network_days`, then apply `0014` to the remote database.
Before that deploy, confirm that the deployed Explorer already asks for
[windows](#network-history): an older one that sends `?days=` gets `400` and
shows Sellers online as unavailable. A Worker older than that deploy still uses
the table: with the table dropped, its daily summary fails (logging
`DISCOVERY_NETWORK_ROLLUP_FAILED`), its `?days=` reads answer `503`, and its
pruning stops before the hourly rows. So never apply `0014` before that deploy,
and do not roll the Worker back past it once `0014` is applied; if an older
Worker is ever needed again, first re-create the table with a new generated
migration, with founder approval, and never edit `0014`.

`0015` also goes the other way: first deploy the open-registration Worker, then
apply `0015` to the remote database right away. Until it is applied,
`invite_hash` is still `NOT NULL`, so every new registration answers `503`
(nothing is written); re-registering an active NodeId, revoked NodeIds,
publishing and reads keep working. Applying `0015` first is not reversible and
breaks the older Worker's invite registrations the same way, so never apply it
before that deploy, and do not roll the Worker back past it once `0015` is
applied. The Worker no longer accepts the old `{invite, nodeId}` body, so
release the seller command and installers that send `{nodeId}` with the same
deploy.

Tests run the same HTTP cases against the in-memory adapter and a `node:sqlite`
D1 double that applies every real migration in order
(`tests/support/d1-sqlite.ts`). They also check the listing query plan and count
written rows, so CI needs no Cloudflare account.

## Cost

D1 bills rows read, rows written and storage. Statements and round trips are not
billed by themselves, but they set latency and count toward Worker limits. Two
root scripts measure both; neither stores anything.

`pnpm d1:analytics` reads seven complete UTC days of account-level D1 analytics
(Cloudflare GraphQL `d1AnalyticsAdaptiveGroups`) and the size of both databases
(`wrangler d1 info`). It takes `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` from the environment, or Wrangler's own login, and
prints only the table or a static error code. It runs Wrangler with
`WRANGLER_WRITE_LOGS=false`, so the login token never reaches Wrangler's debug
log file. Baseline for `gyblos-discovery`, 2026-11-20 to 2026-11-26:

```text
database          size MB  read queries  write queries  rows read  rows written  p50 ms  p95 ms
----------------  -------  ------------  -------------  ---------  ------------  ------  ------
gyblos-discovery  0.29     403574        320358         2566597    712950        0.22    0.88
```

`pnpm d1:bench` builds the index as the Worker does, with every D1 store
(records, registrations, GitHub claims, seller names and the model registry)
over the SQLite-backed D1 test harness, and runs each operation once. It counts
statements, round trips (direct statements plus batches), batches, the most
bound parameters in one statement (D1 refuses more than 100) and full scans:

```text
operation           statements  round trips  batches  max params  full scans
------------------  ----------  -----------  -------  ----------  ----------
publish.catalog1    13          3            1        18          4
publish.catalog64   13          3            1        18          4
read.network        7           5            2        5           7
read.models         1           1            0        5           1
read.offerHistory   2           2            0        4           1
read.networkWindow  3           3            0        14          0
cron.rollupHours    99          4            1        14          0
```

`publish.catalog1` and `publish.catalog64` are a registered NodeId publishing
its first catalog, of 1 and of 64 models (the most a record allows); the
64-model catalog still writes in one batch. The prune of expired rows adds one
batch of 8 statements to the first new NodeId per minute per instance and is not
counted above. `read.network` lists two online sellers. The read rows bypass the
response cache, `read.offerHistory` asks for the longest window of one node and
`read.networkWindow` for 90 one-day buckets. `cron.rollupHours` is a catch-up
run that rolls up the most hours a run allows; a run with nothing to roll up
sends one statement, and the scheduled heartbeat write and GitHub claim recheck
are not counted. The counts come from a small synthetic dataset; rows read grow
with the data. A full scan is a statement whose local SQLite plan has a `SCAN`
step, which includes small tables and intermediate results such as a `WITH`
clause, so the count flags a plan change rather than a cost by itself.

Both catalog sizes retain the same bound-parameter limits with and without a
signed seller policy.

`tests/d1-load.test.ts` caps every operation at these counts, so a change that
sends more statements, round trips, batches, bound parameters or full scans
fails until the cap is raised on purpose.

## Operations

Deploying, applying remote migrations, changing secrets, rolling back and
operating registrations for this service is a maintainer procedure kept outside
the repository; the first deployment of the [mainnet index](#mainnet-index) is
listed below. The resource names and bindings are in
`apps/discovery-index/wrangler.jsonc`. Uptime and problem-code alerting for the
public service is in [Public service alerts](public-service-alerts.md). To check
the deployed index:

```sh
curl -s https://discovery.gyblos.com/v1/health
```

The output is similar to the following:

```text
{"ok":true,"records":4,"publish":"registered"}
```

### Mainnet index

The mainnet index is the `mainnet` env of the same Worker in
`apps/discovery-index/wrangler.jsonc`: Worker `gyblos-discovery-mainnet`, D1
database `gyblos-discovery-mainnet`, its own rate-limit namespaces,
`DISCOVERY_NETWORK` set to `mainnet` (the mainnet 8004 registry) and the custom
domain `discovery-mainnet.gyblos.com`, whose DNS record Cloudflare creates on
the first deploy. The devnet Worker, its database and its domain are unchanged.
`pnpm workers:check` bundles both envs.

Each step below needs founder approval. Run them from `apps/discovery-index`
with Cloudflare credentials for the Gyblos account. Wrangler takes its env from
`CLOUDFLARE_ENV` when `--env` is absent, so clear it first. Both secrets are set
with `wrangler secret put`, never in `wrangler.jsonc`:

```sh
cd apps/discovery-index
unset CLOUDFLARE_ENV
```

1. Apply the migrations to the mainnet database before the first deploy (the
   scheduled recheck needs migration `0007`):

   ```sh
   pnpm exec wrangler d1 migrations apply gyblos-discovery-mainnet --env mainnet --remote
   ```

2. Deploy the mainnet Worker. Reads work at once. Until the RPC secret is set,
   `/v1/registrations` answers `503`, so no NodeId is registered and nobody can
   publish yet:

   ```sh
   pnpm exec wrangler deploy --env mainnet
   ```

3. Set the mainnet RPC URL. Paste a mainnet RPC URL with the provider key in its
   path, never a `?api-key=` URL. With Alchemy, the devnet app key also serves
   the mainnet endpoint once Solana mainnet is enabled on that app; check that
   first:

   ```sh
   pnpm exec wrangler secret put DISCOVERY_SOLANA_RPC_URL --env mainnet
   ```

4. Optional, and not recommended on mainnet: set the publish allowlist
   ([Publish modes](#publish-modes)). Leave it unset to keep the index in
   `registered` mode, where only sellers admitted with registration, and so
   bound in the mainnet 8004 registry, publish. An allowlisted NodeId skips that
   registration check, and `pnpm index:revoke --env mainnet` does not stop it:
   only removing it from the secret does. If an exception is needed, paste the
   NodeIds comma-separated; the mainnet index ignores `*`:

   ```sh
   pnpm exec wrangler secret put DISCOVERY_PUBLISH_ALLOWLIST --env mainnet
   ```

5. Check the mainnet index:

   ```sh
   curl -s https://discovery-mainnet.gyblos.com/v1/health
   ```

   The output is similar to the following; `publish` is `allowlist` once step 4
   is done and `registered` without it:

   ```text
   {"ok":true,"records":0,"publish":"registered"}
   ```

## Seller policy declarations

A seller can add a `Gyblos-Seller-Policy` header to `POST /v1/records` for a
signed catalog. The optional
[signed declaration](../packages/protocol/SPEC.md#seller-policy-declaration-v1)
binds the shared generation ceiling, each model ceiling and credit eligibility
to that exact catalog. A missing or invalid declaration leaves policy unknown.
Neither internal budgets nor engine credentials belong here.

`GET /v1/sellers?model=<model>&policy=1` requests the declaration as an optional
`policy` string on each seller entry. The query also accepts `transport=https`
or `transport=auto`. The cache distinguishes both selectors. The ordinary page
still contains only the signed catalog and presence per seller. The HTTP adapter
opts in with `includePolicy: true` and checks the proof again. An older index
may reject this query, so use the ordinary query for mixed deployments.
Eligibility never authorizes credit, and capacity offers no guarantee that a
slot is free.

Before deploying the updated index, apply the generated `0016_seller_policy.sql`
migration through the existing D1 procedure with operator approval. Its nullable
`discovery_catalogs.seller_policy` column follows the listed catalog, so a
renewal keeps the previous policy until its presence arrives. Existing rows need
no backfill. Replacing a catalog without a declaration clears the old proof.

## Seller release declarations

A released seller adds the optional `Gyblos-Seller-Version` header to its
existing signed presence POST. Its value is the release, a colon and the hex
Ed25519 signature of the canonical object `{presenceSignature, version}` under
the domain `gyblos/seller-version/v1\n` (ending in a newline). The index
verifies the declaration with the presence's NodeId. It stores only the version
and matching presence sequence. Older readers receive the same signed envelopes,
and older index writers can still publish after migration. A heartbeat with an
absent or invalid proof gives an unknown version.

`GET /v1/versions` returns
`{active, unknown, versions: [{version, nodes}], truncated}`. Only unexpired,
non-withdrawn catalogs with matching live presence count. Version groups are
sorted by release string. The flag indicates the source or response cap was
reached. `GET /v1/versions?node=<NodeId>` returns `{nodeId, version}` (null for
an unknown release) or 404 when inactive. Both reads use the public cache and
read limits. These are current declarations, not a history or proof of binary
integrity.
