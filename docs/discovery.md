# Discovery

A discovery index is an untrusted cache of node-signed public records. Sellers
publish a signed catalog (the models they serve) and a short-lived presence
(proof they are online). Buyers ask the index which sellers list a model, then
verify every record themselves and contact each seller directly over Iroh or
HTTPS.

- The client is `packages/discovery-http` (`@gyblos/discovery-http`).
- Each network has its own default index (`DISCOVERY_INDEX_URLS` in
  `@gyblos/config/discovery`): `https://discovery.gyblos.com/v1` on devnet and
  `https://discovery-mainnet.gyblos.com/v1` on mainnet. A node uses the index of
  its `node.network`; a buyer without `discovery.baseUrl` uses the index of its
  request network, and refuses a network that has none. Anyone can run another
  index.
- The reference index is `apps/discovery-index`; its endpoints, limits and
  storage are in [discovery-index.md](discovery-index.md).
- The signed record formats, domains and signing bytes are in
  [`packages/protocol/SPEC.md`](../packages/protocol/SPEC.md). This page owns
  the trust model, the buyer and seller duties and the HTTP wire contract.

## Trust model

The index never vouches for identity and never sees prompts, offers or payments.
Assume it can lie, omit sellers, replay old records or return garbage. The
client therefore:

- re-verifies every entry with protocol `verifyPublicV2`: the catalog's Ed25519
  signature by its NodeId under the v2 domain, both lifetimes at the caller's
  `now`, and the presence against that exact catalog (owner, NodeId, sequence,
  lifetime and `catalogDigest`);
- drops and counts (`dropped`) entries that fail, list another model, are at or
  below the caller's `lastSequence`, or lose to a higher-sequence entry for the
  same NodeId, instead of failing the whole page;
- reads at most about 1 MiB before `JSON.parse`, validates the page shape
  strictly, applies one deadline to the whole request and refuses redirects;
- accepts only `https` base URLs (plain `http` only on loopback, for tests).

A verified record proves only that the NodeId key signed it. The `owner` field
is self-declared: the buyer still checks the owner-to-NodeId binding in the 8004
agent registry (see [identity.md](identity.md)) before it selects a seller.

## Client API

All functions take an injected `fetch` and never use the global one. Each
accepts an optional `timeoutMs` and `signal`.

| Function                                                                       | What it does                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `fetchSellers({ baseUrl, model, fetch, now, limit?, cursor?, lastSequence? })` | Returns `{ sellers, dropped, next, generatedAt }`. Each seller is `{ catalog, presence, withdrawal: null }` (`DiscoveredSeller`). `limit` (default 50, at most 200) is always sent. A NodeId repeated within a page keeps its highest catalog sequence. `next` is the opaque cursor. |
| `publishRecord({ baseUrl, record, fetch })`                                    | Posts one signed record (body at most 34,816 bytes). Resolves `{ ok: true }` on `201`.                                                                                                                                                                                               |
| `registerSeller({ baseUrl, nodeId, fetch })`                                   | Registers the public NodeId for permission to publish (`POST /registrations`). Resolves `registered` (`201`) or `already-active` (`200`).                                                                                                                                            |
| `submitGithubClaim({ baseUrl, signed, fetch })`                                | Posts a node-signed GitHub claim (`POST /identity/github`). Resolves `{ state, reason, retryAfter? }`; `retryAfter` (seconds) comes only with `CHECK_DEFERRED`.                                                                                                                      |
| `fetchGithubClaim({ baseUrl, nodeId, fetch })`                                 | Reads one NodeId's GitHub claim (`GET /identity/github/<nodeId>`), with its `issuedAt` and node `signature` (`signature` is null when the index has none that verifies for the served claim; both are null from an index that predates them), or `null` when the index has none.     |
| `submitSellerProfile({ baseUrl, signed, fetch })`                              | Posts a node-signed seller display name or clear (`POST /profile`). Resolves `{ name }`.                                                                                                                                                                                             |
| `fetchSellerProfile({ baseUrl, nodeId, fetch })`                               | Reads one NodeId's display name (`GET /profile/<nodeId>`) with its `issuedAt` and node `signature`, or `null` on `404 NO_PROFILE`; any other `404` (an index without the route) is `DISCOVERY_HTTP_STATUS`.                                                                          |
| `validateDiscoveryBaseUrl(url)`                                                | Applies the client's URL policy to operator configuration: `https`, or `http` on loopback; no credentials, query string or fragment.                                                                                                                                                 |

`fetchSellers` and `fetchModels({ baseUrl, fetch })` accept the optional boolean
flags `https` and `auto`. Set at most one to true. The default keeps the
original Iroh view. `fetchModels` returns the model names in index order. With
either flag enabled, `fetchSellers` includes a verified `httpsOrigin` when the
seller advertises HTTPS and adds `irohAvailable: true` when that proof also
advertises Iroh. The [transport selection table](#transport-selection) shows
which entries each request returns.

Failures throw `DiscoveryError` with a static code from `DISCOVERY_ERROR_CODES`
and, when a response arrived, its `status`. Messages never echo input or
response text.

| Index answer                                                                         | Client code                                                                            |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `400` `INVALID_RECORD`, `INVALID_SIGNATURE`, `EXPIRED_RECORD`, `UNKNOWN_CATALOG`     | `DISCOVERY_` plus the same name                                                        |
| `400 CATALOG_NETWORK_MISMATCH`                                                       | `DISCOVERY_CATALOG_NETWORK_MISMATCH`                                                   |
| `400 CATALOG_ASSET_MISMATCH`                                                         | `DISCOVERY_CATALOG_ASSET_MISMATCH`                                                     |
| `400` with an unreadable body or another code on publish                             | `DISCOVERY_RECORD_REJECTED`                                                            |
| `400 HTTPS_REQUIRED`                                                                 | `DISCOVERY_INSECURE_URL`                                                               |
| `409` on publish or read                                                             | `DISCOVERY_STALE_RECORD`                                                               |
| `403` on publish                                                                     | `DISCOVERY_PUBLISH_NOT_ALLOWED` (the index does not accept this NodeId as a publisher) |
| `400 INVALID_REGISTRATION`, or another `400`/`403` body on registration              | `DISCOVERY_REGISTRATION_REJECTED`                                                      |
| `403 IDENTITY_NOT_REGISTERED` or `403 NODE_REVOKED` on registration                  | `DISCOVERY_IDENTITY_NOT_REGISTERED`, `DISCOVERY_NODE_REVOKED`                          |
| `400 INVALID_CLAIM` or another `400`/`403` body on a GitHub claim or `POST /profile` | `DISCOVERY_CLAIM_REJECTED` (`INVALID_SIGNATURE` stays `DISCOVERY_INVALID_SIGNATURE`)   |
| `403 UNKNOWN_NODE` and `409` on a GitHub claim or `POST /profile`                    | `DISCOVERY_UNKNOWN_NODE`, `DISCOVERY_STALE_CLAIM`                                      |
| `403 PROFILE_HELD` on `POST /profile` or `GET /profile/<nodeId>`                     | `DISCOVERY_PROFILE_HELD`                                                               |
| `413`, `429`, `503`                                                                  | `DISCOVERY_PAYLOAD_TOO_LARGE`, `DISCOVERY_RATE_LIMITED`, `DISCOVERY_UNAVAILABLE`       |
| Any other status                                                                     | `DISCOVERY_HTTP_STATUS`                                                                |

A deadline is always `DISCOVERY_TIMEOUT`, including one that ends while reading
a rejection body. A caller `signal` cancels header and body reads with
`DISCOVERY_CANCELLED`, even when the injected `fetch` ignores its signal.

## Buyer duties: replay and withdrawal

`fetchSellers` verifies each page on its own and keeps no state. A hostile index
can replay an older record pair that has not expired, or hide a withdrawal and
keep serving the withdrawn catalog. The protocol (SPEC.md, "Trust, references,
replay and withdrawal") makes the consumer responsible for replay state. Before
selecting a seller, the buyer merges index results against its own per-NodeId
state:

- Persist one high-water sequence per NodeId, shared by catalog, presence and
  withdrawal. Keep withdrawal tombstones at least through the maximum catalog
  lifetime. Never reset them on restart.
- Pass `lastSequence: (nodeId) => highWater.get(nodeId)`. Entries whose presence
  sequence is at or below the known value are dropped and counted, so `sellers`
  holds only what is newer than the buyer's state. Raise the high-water mark
  atomically when you accept an entry.
- Never let an index result revive a catalog you hold a withdrawal for. Only a
  higher-sequence catalog reopens it. The index never serves withdrawals, so
  `withdrawal` is always `null`.
- A cold buyer with no state can't detect a replay. The exposure is bounded by
  the presence lifetime (90 s), because every entry needs a live presence.
- Cap the number of pages you follow: `next` comes from the index, and a
  malicious index can return a cursor forever.

## Buyer runtime integration

To use the default index, add a `[discovery]` table to the buyer's
`config.toml`:

```toml
[discovery]
```

Inside `[discovery]` you can set `base_url` (same URL policy as the client) and
`max_pages` (1 to 8, default 8). Each page asks for 200 entries, the index's
largest page, and the whole discovery step has a 10-second deadline. The buyer
reads the first page; when the index has more, it reads up to `max_pages` more
pages starting from a random NodeId and wrapping around to the start (or in
order, if the index's cursors are not NodeIds), so an index that fits is read
whole and a larger one is sampled from a different point each time instead of
failing. The buyer never asks the index for a page chosen by a seller it used,
so past the ceiling a conversation's seller can fall outside the window and the
conversation may move to another seller. A window is a run of consecutive
NodeIds, so an operator that registers many NodeIds just below a seller can
still crowd it out of most windows. A cursor cycle fails with
`BUYER_DISCOVERY_LIMIT`, and no quotes are requested. An index error stops
selection; it never switches the buyer to a different payment path.

The questions of one buyer share each reading of a model's list for 10 seconds,
but a question never uses one that was made before it was asked. If the index
refuses a read because of its limit, the last reading is used again until it is
90 seconds old. A pinned seller that the shared reading lacks is always looked
for in a new one ([ADR 0056](adr/0056-questions-share-the-seller-list.md)). The
rest of `config.toml` is described in
[running-a-node.md](running-a-node.md#optional-buyer-config-toml-and-discovery).

While a seller renews its catalog, the index keeps its previous listing until
the matching presence arrives. A seller that returns after an answer that hid it
is listed again only when that presence arrives, and so is a renewing one on an
index that does not keep the previous listing. A request that meets this gap
waits one second and selects once more before it is refused. It does so only
when both are true:

- the request is about to be refused because no seller can be used, or because
  the pinned seller has no listed price and the buyer never confirmed one. This
  includes Paid Auto after it skipped every listed seller, and the new quote a
  paid question needs when its first one expired; and
- during this request, a complete index read did not list the pinned seller, or
  one of the configured sellers when none is pinned. When open discovery may use
  any seller, a read that lists nobody for the model also counts.

A request that finds a seller, or that waits for one that is busy with another
request, never waits for the index. The wait happens once per request. It does
not hold up other questions, with two exceptions: a buyer without a channel
policy serves one question at a time, and a paid question waiting for its new
quote keeps its seller reserved. The second read is best effort: each index read
then has 3 seconds and asks for 199 entries per page, because the index keeps
each distinct answer for 10 seconds and could otherwise return the same gap. If
another buyer already asked for that page during the gap, it can still return
the gap. If the second read fails, the first refusal stands.

A seller can also report a newer catalog directly while the index still returns
the previous one. The buyer rejects the superseded route. If it has already
waited for that seller after a busy quote, the next scheduled poll uses the same
bounded second read described above. The buyer checks the signed route again
before requesting a quote. This adds no extra pause, extends no deadline and
never resends a prompt. A listing that is still out of date cannot authorize a
connection.

The same gap can hide the name of a model from the list of models that the buyer
serves, before any seller is chosen. A request that names a model the last
reading of that list lacks, or shows only with offers the caller may not use,
waits until one second after that reading. It then reads the sellers of that
model with the same page size and deadline. What it finds is served until the
next reading. Each name is looked up once between two readings, requests for the
same name share the wait, and all the names together cost at most 8 index reads.
A name with a provider prefix, a suffix or a variant can use several of them,
the plain name first.

A paying buyer can keep using an Iroh seller during a short listing gap. This
requires a previously verified Iroh route for that seller. For 90 seconds after
a seller answered a paid question, and while the buyer has a usable channel with
it, the seller stays a candidate for that model when the index does not list it.
This needs the buyer to have seen the seller on the list within the last 10
minutes, so removing a seller from the index takes effect. After 5 minutes
without seeing it, the buyer waits one second and reads the index once more
before it chooses. The buyer asks the seller for its signed catalog and
presence, within the quote window (3 seconds), and then for a price. The owner
check, the replay state, the price limits and the signed quote work as for a
listed seller. A seller that cannot be reached is forgotten at once. A channel
that cannot cover the question is not renewed while the seller is off the list:
the question goes to another seller, or waits one second for the list to show
this one again. The memory is not stored: a buyer that has just started, a first
question and a free question use the index only. The reasons are in
[ADR 0053](adr/0053-known-seller-off-the-list.md).

The index supplies candidate NodeIds and, for HTTPS, signed public origins. The
`[[sellers]]` list in `config.toml` stays an independent NodeId/endpoint list
with expected owners. With `identity` configured, the buyer checks each owner in
the 8004 agent registry and keeps durable binding floors (see
[identity.md](identity.md#durable-buyer-identity-admission)); only an explicit
per-seller `manualTrust: true` overrides that check. Unknown or mismatched index
identities are discarded before anything is stored or dialed. Every candidate
must then return a fresh signed catalog and presence over the authenticated peer
connection. The buyer rechecks identity, exact references and replay state, and
persists what it observed before selection. The final quote rechecks the latest
durable catalog and withdrawal barrier.

When a peer supplies a newer presence before the index catches up, the buyer can
still recognize a verified route after a restart. `discovery-routes-v2.json`
holds up to 1,024 entries, each containing the index sequence and three hashes
for the direct presence, verified listing and route. The buyer still verifies
the signed listing, owner and current catalog before using it. See
[ADR 0111](adr/0111-seller-transports.md).

The buyer keeps its replay state in `discovery-state-v2.json` in the buyer home:
owner, NodeId, shared high-water sequence, catalog and presence digests and
expiries, and withdrawal and conflict sequence barriers. It caches no signed
proof or offer. Equal-sequence conflicts block a NodeId until a higher catalog
arrives. Withdrawals learned from configured signed records survive restarts and
configuration changes. A refresh writes what it verified in one update; when a
later index page fails, the deadline passes or the request is cancelled, it
still writes the records it had already verified before it stops.

The file uses mode 0600 in a 0700 buyer directory, staged replacement and file
and directory synchronization. Windows reports no such modes, so there the buyer
directory and the file must instead grant access only to this account, SYSTEM
and Administrators, read from their ACLs; directory synchronization is skipped.
Updates run under an exclusive `discovery-state-v2.lock`. The buyer stops
selection, and does not repair anything on its own, when:

- another process may hold the lock
  ([left-over locks](recovery.md#left-over-lock-files));
- the state is malformed, has unsafe permissions (or, on Windows, permissions
  that cannot be read), or cannot be persisted;
- the state reaches 1 MiB, or 1,024 identities outside open discovery
  (tombstones and high-water marks are never pruned there).

Stop every buyer that uses this home before you remove a lock the buyer refuses
to replace. Never delete the state file to clear an error, because that also
drops the replay protection it holds. Power-loss durability on Windows is not
established.

### Open discovery

With `open = true` in `[discovery]`, which requires `[identity]`, free requests
can also use sellers that `[[sellers]]` does not list:

```toml
[identity]
rpc_url = "SOLANA_DEVNET_RPC_URL"

[discovery]
open = true
```

Replace `SOLANA_DEVNET_RPC_URL` with an `https` devnet RPC URL without
credentials or a query string; the other `identity` settings are in
[identity.md](identity.md#durable-buyer-identity-admission).

- For each catalog the index lists for the model, the catalog's owner must hold
  that NodeId in the 8004 agent registry. The buyer checks this before it
  remembers anything, exactly as for a configured seller.
- For Iroh, the buyer dials by NodeId through the first relay in
  `GYBLOS_RELAYS`, or the built-in default relay when it is unset. For HTTPS, it
  uses the signed origin for that presence and authenticates the seller's NodeId
  on the connection.
- A configured seller whose identity check fails is not looked up again as an
  open seller under the owner the index lists.
- Configured sellers come first, and the candidate list stays within 16. With
  open discovery, `sellers` may be empty.
- `buyer:free` uses open sellers directly. The automatic buyer (`pnpm buyer`,
  `buyer:chat`, the desktop app) asks its configured sellers first at the
  request's own ceilings. When none can serve, or none is configured, it asks
  the open network at zero price ceilings by default. With paid Auto enabled, it
  uses the configured unit price ceilings and request budget. A seller that
  already won and failed this request is not asked again; configured sellers
  that only declined in the first pass can be asked again in the open pass.
- Paid Auto allows automatic payment sessions with identity-verified sellers
  from the index. Older profiles keep free-only open discovery until the
  operator enables paid Auto. With open discovery, a payment session for a
  seller the user chose in the desktop app may use an unconfigured seller; it
  still passes the identity and discovery checks.
- Stats for open sellers live in memory only; `selection-stats.json` keeps the
  configured sellers alone.

Open discovery has its own bounds:

- The buyer reads every page first. It then drops the sellers that could not
  serve the request (model, reasoning level, network, asset, a context of at
  least the request's `maxTokens`, price ceilings and budget, data policy, the
  `declared-usage` badge, live records). It looks up the seller that served the
  conversation before and the one still holding it warm first, then the rest in
  a random order, so which sellers get a lookup never depends on the index's
  order.
- Each selection makes at most 16 identity lookups of index-only sellers.
  Registry reads run up to four at a time, in draw order, never past the room
  left in the candidate list. Decisions are applied in draw order, and one
  already made is kept when a later read is cancelled. Configured sellers are
  checked on every selection besides. A refused check of an index-only seller (a
  registry refusal or a full identity history) skips that NodeId and owner for
  five minutes in this process, for at most 1,024 pairs. A read the RPC did not
  answer is repeated a few times and is not remembered as a refusal
  ([ADR 0095](adr/0095-unanswered-identity-is-not-a-refusal.md)).
- Every looked-up seller with a verified identity and live signed records is
  eligible; there is no cap on how many. Expiry, withdrawal or conflict ends
  eligibility without deleting any replay floor. Ranking among eligible sellers
  is the selection's job, not admission's.
- Identity and discovery histories each keep at most 1,024 rows, with room for
  configured sellers. With open discovery a full history makes room for a
  newcomer when it can, and refuses it only when no row qualifies:
  - discovery rows of unconfigured sellers whose signed records expired more
    than an hour ago are removed, oldest first. Signed records live at most ten
    minutes, so no older record of that seller can still be replayed;
  - identity rows of unconfigured sellers are removed, earliest admitted first
    and revoked ones last, only to record a newly verified identity. A denied
    lookup removes nothing. A removed identity is checked again like a new one.
    Configured sellers are never removed. Another buyer process forgets a
    discovery row only once it met the same rule, and accepts a missing identity
    only when the table is full and that identity is one the rule could have
    removed; any other disappearance or rollback still stops the buyer.

## Seller duties

Publishing is opt-in. Without it, the seller node sends no request to any
discovery index. `gyblos init` asks whether to list the seller in the public
discovery index and writes the answer to `config.toml`:

```toml
[discovery]
publish = true
# url = "https://discovery.gyblos.com/v1"
```

The `--discovery-publish` and `--discovery-url` flags and the
`GYBLOS_DISCOVERY_PUBLISH` and `GYBLOS_DISCOVERY_URL` variables override the
file; [configuration.md](configuration.md) has the precedence. The URL follows
the client's URL policy.

Publishing alone does not list the seller on the reference index. The index
accepts records only from NodeIds it admits: a seller registers its NodeId once
(`gyblos seller register`; see
[running-a-node.md](running-a-node.md#seller-registration-beta-registration)).
Until then, every publish fails with `DISCOVERY_PUBLISH_NOT_ALLOWED`.

### Publisher

The publisher sends a signed catalog before its presence and keeps both fresh.
Publication failures appear as a static degraded health status. They never start
inference or payment, and never change the paid route.

| Behavior                  | Value                                                                    |
| ------------------------- | ------------------------------------------------------------------------ |
| Publish check             | every 10 seconds, and when an answer that hid the seller ends            |
| Index quota               | at most 10 records in 60 seconds, with room kept for a withdrawal        |
| Repeat presence           | sent when a renewal, a withdrawal and a return would still fit           |
| Request deadline          | 5 seconds, covering headers and body                                     |
| Backoff after a failure   | 10, 20, 40, then 60 seconds (capped)                                     |
| Uncertain acknowledgement | the next attempt signs a fresh, higher-sequence catalog (never a replay) |
| Catalog                   | rotated before it expires                                                |

### Model readiness

Catalog renewal depends on a model-readiness observation. The publisher and
control queries never probe, warm or load the engine. A separate lifecycle:

- checks every 10 seconds, and starts a bounded private one-token warmup when
  the observation has two minutes left, or after it expired or failed;
- checks memory headroom before and after, rejects new out-of-memory events, and
  verifies the startup model name, digest and context;
- anchors a new four-minute observation to each successful warmup;
- skips a check while answers take every place, and renews the observation from
  them instead: four minutes from the last text the engine produced, after it
  names the same model;
- cancels a pending check when inference needs its place: its late result is
  discarded, and the previous observation keeps its own end;
- gives each check a 90-second deadline and one work slot, held until the
  underlying work settles, with no queued backlog.

A running check closes nothing while the previous observation is still valid:
the catalog, presence, quotes and paid requests are served as before it. After a
failed check, a check that reached its deadline, expiry or shutdown, local
catalogs, presence and quotes fail closed at once, and a paid request with a
price given earlier is refused before anything is charged. When an observation
ends without a new one, a check starts at once, and the seller reports `BUSY`
while it runs. The publisher retires on its next tick. See
[ADR 0055](adr/0055-serving-during-an-engine-check.md). Recovery needs a higher
catalog tied to the new observation. These observations say the model was ready
recently; they don't reserve capacity or guarantee admission.

### Shutdown and withdrawal

On shutdown the seller disables local catalog and quote snapshots, cancels
in-flight publication, and tries once to publish a higher signed withdrawal
while the catalog is still valid. If the withdrawal fails, the index drops the
seller when its signed presence and catalog expire.

The shared presence-work queue holds at most 32 entries (the control query
capacity). If a disk operation stalls, cancelled entries keep their slots until
it settles, so later requests are refused instead of piling up.

### Public sequence file

Catalogs, index and peer presences, and withdrawals all reserve their sequence
from one allocator before signing. The seller home stores its high-water mark in
`public-sequence-v2.json`, bound to the NodeId, with mode 0600 in a 0700 seller
directory, an exclusive per-update lock and synchronized atomic replacement. A
sequence is never reused, even when signing or delivery fails. Malformed or
wrong-node state, unsafe paths, lock contention, overflow or an observed
rollback stop publishing.

Keep `public-sequence-v2.json` across restarts and backup restores. Deleting or
rolling back local state is not a supported recovery, because there is no
hardware anti-rollback anchor.

A crash, a forced kill (`kill -9`), Ctrl-\\, closing the terminal or power loss
can leave `public-sequence-v2.lock` behind. Ctrl-C and a normal stop wait for
the write in progress and remove it. The seller replaces the lock when it can
prove that nobody uses it ([left-over locks](recovery.md#left-over-lock-files)).
Otherwise, for example after the home moved to another computer or its container
was recreated, `gyblos doctor` reports `SEQUENCE_LOCK_PRESENT`. To recover:

1. Stop every seller that uses this `GYBLOS_HOME`, including a lab harness. For
   example, check with `pgrep -fl 'gyblos|seller start'`.
2. In the seller directory, remove `public-sequence-v2.lock` and any
   `public-sequence-v2.lock.*` or `public-sequence-v2.json.*.tmp` beside it.
3. Run `gyblos doctor` again. `SEQUENCE_LOCK_PRESENT` no longer appears.

Never edit or delete `public-sequence-v2.json` itself.

## Running an index (wire contract)

Anyone can run an index: multiple discovery sources are part of the design (see
[public-decisions.md](public-decisions.md)). The client and the reference index
both follow this contract. Record formats and signing bytes stay in SPEC.md; the
HTTP service around them can change without touching signatures or golden
vectors.

An index checks records to keep junk out, but acceptance proves only that the
NodeId key signed them. It never vouches for owner identity, registration or
availability, and clients re-verify everything. An index has no reason to store
or log IP addresses, prompts, offers or payments.

The reference base URLs are `https://discovery.gyblos.com/v1` on devnet and
`https://discovery-mainnet.gyblos.com/v1` on mainnet. All paths below are
relative to the base URL. The client refuses redirects, so configure the exact
base URL.

Common rules:

- **HTTPS only.** A request that doesn't arrive over `https`, whatever its
  method or path, gets `400 {"error":"HTTPS_REQUIRED"}` before any other check.
  It is never redirected, so a request body is never resent in the clear. An
  index created for development also accepts `http` on a loopback host.
- **Errors** are `{"error":"<CODE>"}` with a static code. An index never echoes
  request input. Unknown paths answer `404 {"error":"NOT_FOUND"}`.
- **Headers.** Every response carries `X-Robots-Tag: noindex` and
  `X-Content-Type-Options: nosniff`. `GET` and `HEAD` on `/sellers`, `/models`,
  `/uptime` and `/health` carry `Access-Control-Allow-Origin: *` on every
  status, errors included. A `200` from `/sellers`, `/models` or `/uptime`
  carries `Cache-Control: public, max-age=10`; every other response carries
  `Cache-Control: no-store`.
- **No sessions or CAPTCHA.** Publishers authenticate by signature. Rate limits,
  the size cap and one stored record per kind per NodeId bound abuse.

### `POST /records`

- **Request:** `Content-Type: application/json` (optionally `; charset=utf-8`),
  body `{"record":<signed envelope>}` by default, where the envelope is
  `{"record":<public v2 record>,"signature":"<hex>"}`. At most 34,816 bytes (a
  canonical record may be 32 KiB, plus the envelope).
- **Optional route proof.** For an HTTPS presence, pass `httpsProof` to
  `publishRecord`. The compact body is
  `{"record":<signed envelope>,"httpsProof":"<proof>"}`, in that order. The
  separate field makes older indexes reject the announcement instead of
  advertising an HTTPS-only seller as available over Iroh. The client never
  retries an announcement without its proof. The
  [proof format](../packages/protocol/SPEC.md#seller-https-route-proof) binds
  the public origin and optional Iroh availability to that presence. A proof on
  a different record, or one with an invalid signature or origin, gives
  `400 INVALID_SIGNATURE` after the record checks. A newer presence replaces the
  entire route, including when it omits the proof.
- **Checks:** strict shape (unknown fields rejected), canonical encoding and
  size, the Ed25519 signature by `record.nodeId` under the v2 domain for its
  kind, and lifetimes against the index clock. A record may be issued up to 5 s
  ahead of the index clock, with no expiry grace (`issuedAt <= now + 5 s`,
  `now < expiresAt`), and lives at most 600 s (catalog and withdrawal) or 90 s
  (presence). A catalog must price every offer on the index's own network
  (`CATALOG_NETWORK_MISMATCH` otherwise) and, where the index pins the mint, in
  that mint (`CATALOG_ASSET_MISMATCH` otherwise).
- **Sequence:** one high-water mark per NodeId, shared by all three kinds. A
  record at or below it is stale. The mark outlives the record by at least the
  600 s catalog lifetime, so stale replays stay rejected.
- **References:** a presence or withdrawal must reference the NodeId's current,
  live, non-withdrawn stored catalog exactly as `referenceV2` in
  `packages/protocol` does.
- **Effects:** a catalog becomes the NodeId's current catalog. If the previous
  catalog has a live presence, both may stay listed until the new catalog's
  presence arrives or they expire; otherwise the old presence is cleared. A
  presence replaces the previous presence. A withdrawal tombstones the
  referenced catalog and clears its presence. Only a higher-sequence catalog
  reopens a withdrawn NodeId; a presence never revives it.
- **Admission:** an index may accept records only from NodeIds it admits (an
  allowlist or registration). It may refuse an unadmitted claimed `nodeId` with
  `403` before verifying the signature.

| Status | Body                       | Meaning                                                         |
| ------ | -------------------------- | --------------------------------------------------------------- |
| `201`  | `{"ok":true}`              | Stored.                                                         |
| `400`  | `INVALID_RECORD`           | Wrong content type, shape, encoding or size of the record.      |
| `400`  | `INVALID_SIGNATURE`        | Signature does not verify.                                      |
| `400`  | `EXPIRED_RECORD`           | Not valid yet, expired, or lifetime too long.                   |
| `400`  | `UNKNOWN_CATALOG`          | Reference does not match a live, non-withdrawn stored catalog.  |
| `400`  | `CATALOG_NETWORK_MISMATCH` | A catalog prices its offers on another network than the index.  |
| `400`  | `CATALOG_ASSET_MISMATCH`   | The index pins a mint and the catalog prices in another.        |
| `400`  | `HTTPS_REQUIRED`           | The request did not use `https` (any route).                    |
| `403`  | `PUBLISH_NOT_ALLOWED`      | The index does not admit this NodeId as a publisher.            |
| `409`  | `STALE_RECORD`             | Sequence at or below the NodeId's high-water mark.              |
| `413`  | `PAYLOAD_TOO_LARGE`        | Body over 34,816 bytes.                                         |
| `429`  | `RATE_LIMITED`             | Per-IP, per-NodeId or capacity limit; `Retry-After` in seconds. |
| `503`  | `DISCOVERY_UNAVAILABLE`    | Storage, limits or publishing not configured, or a failure.     |

### `POST /registrations`

An index that admits publishers by registration exposes this route. The body is
`{"nodeId":"<64 lowercase hex>"}`. The index reads the NodeId's 8004 agent
registry binding itself; the request carries nothing else.

| Status | Body                            | Meaning                                                          |
| ------ | ------------------------------- | ---------------------------------------------------------------- |
| `201`  | `{"ok":true,"status":"active"}` | Admitted.                                                        |
| `200`  | `{"ok":true,"status":"active"}` | Already admitted.                                                |
| `400`  | `INVALID_REGISTRATION`          | Wrong content type, size or shape.                               |
| `403`  | `IDENTITY_NOT_REGISTERED`       | No 8004 agent registry binding for this NodeId.                  |
| `403`  | `NODE_REVOKED`                  | The index operator revoked this NodeId.                          |
| `413`  | `PAYLOAD_TOO_LARGE`             | Body over the index's limit.                                     |
| `429`  | `RATE_LIMITED`                  | Rate limit; `Retry-After` in seconds.                            |
| `503`  | `DISCOVERY_UNAVAILABLE`         | Registration not configured, registry unreachable, or a failure. |

### Transport selection

The automatic buyer can read an older index. Only an exact
`400 {"error":"INVALID_QUERY"}` on a combined query allows one more GET without
the transport parameter. The client keeps the original deadline, pagination and
signature checks. On a seller query it also keeps `policy=1` when requested. An
explicit HTTPS policy never makes the second request.

`GET /sellers` and `GET /models` accept the same optional `transport` query
parameter. Unknown values and repeated parameters return `400 INVALID_QUERY`.

| Query parameter   | Eligible sellers                       | Fields on each seller entry                             |
| ----------------- | -------------------------------------- | ------------------------------------------------------- |
| Omitted           | Iroh, including sellers offering both  | `catalog`, `presence`                                   |
| `transport=https` | HTTPS, including sellers offering both | `catalog`, `presence`, `httpsProof`                     |
| `transport=auto`  | All three modes                        | `catalog`, `presence`, plus `httpsProof` when available |

On `GET /sellers`, add `policy=1` to any of these queries to request the
[signed seller policy](discovery-index.md#seller-policy-declarations) alongside
the route. The policy describes supported models and shared limits for this
catalog. The HTTPS proof covers the current presence. Each is verified
independently.

The index applies this filter before pagination and counts each NodeId once per
model. Use the same transport selection on every page. The automatic query
returns both routes for a dual seller in one entry. A malicious index can omit a
proof or a seller. Clients reject malformed or unverifiable proofs and
authenticate the peer independently before using a route.

### `GET /sellers?model=<modelId>&limit=<n>&cursor=<c>`

- `model` is required: a model identifier of at most 128 characters in the
  protocol identifier charset. `limit` defaults to 50; larger values than 200
  are clamped. `cursor` is the `next` value of a previous page. A missing or
  malformed `model`, a malformed `limit` or `cursor`, an unknown parameter, or a
  repeated parameter gives `400 {"error":"INVALID_QUERY"}`.
- The default `200` body is
  `{"sellers":[{"catalog":<envelope>,"presence":<envelope>}],"next":<cursor or null>,"generatedAt":<index time in ms>}`.
  Envelopes are returned byte-for-byte as published.
- A seller is included when its current catalog lists `model`, is live and not
  withdrawn, and its current presence is live and references that catalog. Order
  is deterministic (reference index: NodeId ascending, so a seller keeps its
  place when it republishes its presence and paging never skips one that stays
  listed). Ranking is the buyer's job.
- Cursors are opaque: pass `next` back verbatim, and never parse or build one.
  The client accepts 1 to 512 characters of `[A-Za-z0-9._~-]`. `next` is `null`
  on the last page.
- The response is at most 1 MiB. The index stops adding entries before that size
  and returns `next`, so a page can hold fewer than `limit` entries.
- An index may serve a `200` page from a cache for up to 10 seconds, so
  `generatedAt` can be that old. Errors are never cached.
- Errors: `400 INVALID_QUERY`, `400 HTTPS_REQUIRED`, `429 RATE_LIMITED`,
  `503 DISCOVERY_UNAVAILABLE`.

### `GET /models`

The only accepted parameter is [`transport`](#transport-selection). The default
result is `{"models":[{"id":"<modelId>","sellers":<n>}],"generatedAt":<ms>}`. An
explicit selection adds the matching top-level `"transport":"https"` or
`"transport":"auto"`. Counts cover live sellers in the selected view, with the
same liveness rules as `/sellers`. Results are ordered by descending seller
count and then model ID, up to 500 models. Model names are hints. The buyer
still verifies each seller through `/sellers`.

### `GET /health`

Returns `200 {"ok":true,"records":<count of stored unexpired records>}` or
`503 {"error":"DISCOVERY_UNAVAILABLE"}`. The reference index adds `"publish"`,
its publish mode; clients must not rely on it.

### Reference index extensions

The reference index also serves `GET /uptime?node=<NodeId>`, a public uptime
report built from the presences it accepted. It is not part of the contract a
client relies on; see [discovery-index.md](discovery-index.md#uptime). It also
accepts and serves seller GitHub claims under `/identity/github`, outside the
client contract; see [discovery-index.md](discovery-index.md#github-claims). It
also accepts and serves seller display names under `/profile`, outside the
client contract; see [discovery-index.md](discovery-index.md#seller-names).
