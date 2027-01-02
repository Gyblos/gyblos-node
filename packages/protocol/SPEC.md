# Gyblos protocol specification

This package owns canonical JSON, domain-separated signature bytes, the signed
inference offer wire shape, the Engine contract and the shared error taxonomy.
It has no SDK or workspace dependencies, filesystem access, network calls or
import-time process lifecycle. It uses the standard TextEncoder and Web Crypto
APIs; callers adapt their wallets.

Sections are ordered as the contracts were added, so a later section can
supersede an earlier one. The matrix below names the active version of each
channel and envelope; sections for retired versions explain frozen vector bytes
only.

## Version matrix

Gyblos service identifiers (Iroh ALPNs and HTTPS service selectors).
A seller registers each one only when its host composes
the matching service (`packages/transport-iroh/src/endpoint.ts`).

| ALPN                      | Version | Status                                                                                           | Golden vectors                                                                                                                                             | Section                                                                   |
| ------------------------- | ------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `gyblos/control/1`        | 1       | Active; carries v2 public records and offers                                                     | `control-v2.json`, `control-v2-mtok.json`                                                                                                                  | [Control contracts](#control-contracts-and-iroh-runtime)                  |
| `gyblos/free/4`           | 4       | Active                                                                                           | `free-execution-v4.json`                                                                                                                                   | [Free inference execution v4](#free-inference-execution-v4)               |
| `gyblos/free-stream/4`    | 4       | Active                                                                                           | `free-stream-v4.json`                                                                                                                                      | [Free streaming execution v4](#free-streaming-execution-v4)               |
| `gyblos/session/4`        | 4       | Active when the seller has reusable sessions                                                     | `batch-channel-v4.json`, `batch-prepare-v4.json`, `batch-startup-v4.json`, `batch-stream-reasoning-v4.json`, `batch-stream-v4.json`, `batch-tools-v4.json` | [Active common tool-aware execution](#active-common-tool-aware-execution) |
| `gyblos/session/6`        | 6       | Active alongside `gyblos/session/4` (response blocks, sealed final block)                        | `session-blocks-v6.json`                                                                                                                                   | [Session block checkpoints](#reusable-session-block-checkpoints-v6)       |
| `gyblos/session/7`        | 7       | Negotiated, for interleaved recounted requests on one paid channel                               | `session-window-v7.json` (negotiation), `session-blocks-v6.json` (shared encoding)                                                                         | [Session block checkpoints](#reusable-session-block-checkpoints-v6)       |
| `gyblos/session-stop/1`   | 1       | Active alongside `gyblos/session/4`                                                              | `session-stop-v1.json`                                                                                                                                     | [Session stop notice v1](#session-stop-notice-v1)                         |
| `gyblos/session-top-up/1` | 1       | Active alongside `gyblos/session/4`; a buyer sends it only with automatic continuation           | `session-top-up-v1.json`                                                                                                                                   | [Session top-up v1](#session-top-up-v1)                                   |
| `gyblos/receipt/1`        | 1       | Active                                                                                           | `receipt-channel-v1.json`                                                                                                                                  | [Receipt exchange channel v1](#receipt-exchange-channel-v1)               |
| `gyblos/http/1`           | 1       | HTTP over Iroh; endpoints register it by default, but the seller node and buyer apps turn it off | —                                                                                                                                                          | [Canonical JSON and signing bytes](#canonical-json-and-signing-bytes)     |
| `gyblos/http/2`           | —       | Reserved identifier; never registered                                                            | —                                                                                                                                                          | [Control contracts](#control-contracts-and-iroh-runtime)                  |

Retired channels: `gyblos/session/1`, `/2` and `/3` (vectors
`batch-*-v1.json` to `batch-*-v3.json`), `gyblos/session/5` (vectors
`session-blocks-v5.json`) and `gyblos/paid-stream/1`. Active parsers reject
them. The signing domain `gyblos/signed-inference-offer/v1\n` is
retired with its payload and is never reused.

Signed records and envelopes outside the Iroh channels:

| Contract                    | Active version                   | Golden vectors                                          | Section                                                                                                                                                        |
| --------------------------- | -------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public discovery records    | v1 and v2                        | `public-discovery-v1.json`, `control-v2.json`           | [Public discovery records](#public-discovery-records-version-1)                                                                                                |
| Seller HTTPS route proof    | v1                               | `seller-https-v1.json`                                  | [Seller HTTPS route proof](#seller-https-route-proof)                                                                                                          |
| HTTPS peer connection proof | v1                               | `https-peer-v1.json`                                    | [HTTPS peer connections](#https-peer-connections)                                                                                                              |
| Usage receipts              | v1 (free), v2 and v3 (paid)      | `receipt-v1.json`, `receipt-v2.json`, `receipt-v3.json` | [Usage receipts v1](#usage-receipts-v1), [Paid receipt/v2](#paid-receiptv2-signed-channel-reference), [Paid receipt/v3](#paid-receiptv3-interleaved-approvals) |
| Receipt upload envelope     | v1 (v2 contract only, not wired) | `receipt-upload-v1.json`, `receipt-upload-v2.json`      | [v1](#receipt-upload-envelope-v1), [v2](#receipt-upload-envelope-v2)                                                                                           |
| Observation upload envelope | v1                               | `observation-upload-v1.json`                            | [Observation upload envelope v1](#observation-upload-envelope-v1)                                                                                              |
| Identity claim              | v1                               | `identity-claim-v1.json`                                | [Identity claim v1](#identity-claim-v1)                                                                                                                        |
| Profile claim               | v1                               | `profile-claim-v1.json`                                 | [Profile claim v1](#profile-claim-v1)                                                                                                                          |
| Model verification          | v1                               | `model-verification-v1.json`                            | [Model verification v1](#model-verification-v1)                                                                                                                |
| Promo code token            | v1                               | `promo-code-v1.json`                                    | [Control contracts](#control-contracts-and-iroh-runtime)                                                                                                       |
| Free credit tokens          | v2 grant and claim               | `free-credit-grant-v2.json`                             | [Free credit tokens, version 2](#free-credit-tokens-version-2)                                                                                                 |

## Contents

- [Version matrix](#version-matrix)
- [Canonical JSON and signing bytes](#canonical-json-and-signing-bytes)
- [Signatures, contracts and compatibility](#signatures-contracts-and-compatibility)
- [Public discovery records, version 1](#public-discovery-records-version-1)
- [Seller HTTPS route proof](#seller-https-route-proof)
- [HTTPS peer connections](#https-peer-connections)
- [Control contracts and Iroh runtime](#control-contracts-and-iroh-runtime)
- [Free credit tokens, version 2](#free-credit-tokens-version-2)
- [Free inference execution v4](#free-inference-execution-v4)
- [Usage receipts v1](#usage-receipts-v1)
- [Receipt exchange channel v1](#receipt-exchange-channel-v1)
- [Reusable buyer-authorized payment session port](#reusable-buyer-authorized-payment-session-port)
- [Reusable session v3 streaming (retired)](#reusable-session-v3-streaming-retired)
- [Reusable conversation session channel v2 (retired)](#reusable-conversation-session-channel-v2-retired)
- [Reusable single-seller session channel v1 (retired)](#reusable-single-seller-session-channel-v1-retired)
- [Active common tool-aware execution](#active-common-tool-aware-execution)
- [Reusable session block checkpoints (v6)](#reusable-session-block-checkpoints-v6)
- [Session stop notice v1](#session-stop-notice-v1)
- [Session top-up v1](#session-top-up-v1)
- [Paid receipt/v2: signed channel reference](#paid-receiptv2-signed-channel-reference)
- [Paid receipt/v3: interleaved approvals](#paid-receiptv3-interleaved-approvals)
- [Receipt upload envelope v1](#receipt-upload-envelope-v1)
- [Receipt upload envelope v2](#receipt-upload-envelope-v2)
- [Observation upload envelope v1](#observation-upload-envelope-v1)
- [Identity claim v1](#identity-claim-v1)
- [Profile claim v1](#profile-claim-v1)
- [Model verification v1](#model-verification-v1)

## Canonical JSON and signing bytes

The representation preserves the existing inference-offer encoder. Null,
booleans and strings use JSON.stringify. Safe integer numbers remain JSON
numbers, including negative values; negative zero becomes zero. Floating-point,
nonfinite and unsafe numbers, undefined, bigint, symbols and functions are
unsupported. Object own enumerable string keys are sorted using JavaScript
String comparison (UTF-16 code units), encoded individually and joined without
whitespace. Arrays retain order. Use JSON data: this is the existing encoder,
not a claim of RFC 8785 compliance or a new validator for arbitrary JS objects.

Atomic monetary amounts are **decimal strings**. Existing issuedAt/expiresAt,
token bounds, context size and schema version remain safe integer JSON numbers.
Do not convert those existing numeric fields to strings during extraction.

Signing bytes are UTF-8(domain + canonicalJson(value)). Domain prefixes follow
gyblos/&lt;kind&gt;/v&lt;n&gt; followed by one real LF byte, not the two
characters backslash and n. Callers select the domain; the helpers do not
introduce a new domain policy. `./constants` names `GYBLOS_ALPN`
(`gyblos/http/1`, the Iroh ALPN).

## Signatures, contracts and compatibility

`sign` invokes an injected byte signer; it must use Ed25519. `verify` uses Web
Crypto Ed25519 with a raw 32-byte public key. Signature encoding is the caller's
responsibility.

`EngineUsage` retains camelCase domain counters. `EngineWireUsage` retains the
distinct snake_case wire counters; inferenceWireUsage performs the existing
mapping. Engine completion reasons and error-code strings retain their values.
`ProtocolError` keeps Error's existing name/message and enumerable code.
Payment, node and buyer code throw and compare this same constructor and
`PROTOCOL_ERROR_CODES` catalog directly; there are no payment-package aliases.

## Public discovery records, version 1

The package adds `parsePublicRecord`, `signPublicRecord`, `verifyPublicRecord`
and `catalogDigest`, available from the root or `./public-records`. Types also
have an explicit `./public-types` entry. These pure functions do not publish,
resolve identities, connect, load a wallet, track peers or authorize payments.

Every public envelope is exactly `{ record, signature }`. Signatures are
Ed25519, encoded as **128 lowercase hexadecimal characters**. The signer is the
**node key**, whose raw 32 public bytes are the lowercase 64-character Iroh
NodeId. The owner is a canonical Base58 32-byte Solana address. The domains are
`gyblos/catalog/v1\n`, `gyblos/presence/v1\n` and `gyblos/withdrawal/v1\n`, each
with a real terminal LF. The signature covers UTF-8(domain + canonical JSON of
record), using the unchanged encoder above. Do not normalize model aliases or
other fields after signing.

All three records have exactly these common fields:

| Field                   | Wire representation                                                     |
| ----------------------- | ----------------------------------------------------------------------- |
| `schemaVersion`         | Integer `1`                                                             |
| `kind`                  | `catalog`, `presence` or `withdrawal`                                   |
| `owner`                 | Solana owner address; not a registration claim                          |
| `nodeId`                | Raw Ed25519 node public key, lowercase hex                              |
| `sequence`              | Positive safe integer, increasing across **all three kinds** per NodeId |
| `issuedAt`, `expiresAt` | Nonnegative safe integers, Unix milliseconds                            |

Additional fields are closed, including every nested object:

| Kind         | Additional fields                     |
| ------------ | ------------------------------------- |
| `catalog`    | `models`, `dataPolicy: { retention }` |
| `presence`   | `catalogDigest`, `state: "alive"`     |
| `withdrawal` | `catalogDigest`                       |

Retention is `none`, `may-retain` or `unspecified`. It is a seller declaration,
not an enforced privacy guarantee. Each model listing has exactly `modelId`,
`variant`, `quantization`, `contextTokens` and `pricing`. Variant/quantization are
explicit identifiers or null (unknown); null does not mean unquantized. Model
identifiers are case-sensitive ASCII tokens, up to 128 characters, permitting
letters, numbers, `.`, `_`, `:`, `-` in nonempty slash-separated components;
URL schemes, empty/traversal components and whitespace are rejected. Distinct
variants/quantizations can coexist; duplicate triples are rejected. A custom
model is allowed. There is no verified-model badge in this schema.

Pricing is exactly `{ network, asset, unit, inputAtomic, outputAtomic }`.
`network` is a syntactic Solana CAIP-2 identifier; `asset` is a Base58 mint
address; `unit` is `token`. Amounts are **atomic units per input/output token**,
as canonical unsigned decimal strings (no leading zeros), bounded by u64.
Both zero prices are valid. No token symbol, decimal precision, mint existence,
network trust or payment eligibility is inferred. Consumers must verify the
live private payment offer independently and check its mint/network/budget.

Limits are exported from `constants.ts`: up to 64 listings, context from 1 to
10,000,000 tokens, canonical record up to 32 KiB, catalog/withdrawal lifetime up
to 10 minutes, presence lifetime up to 90 seconds. The suggested 30-second
heartbeat is a starting value, not a scheduler or a measured freshness result.
The size limit covers the **canonical record**, not a raw HTTP body: adapters
must bound raw input before JSON parsing and bound envelope/signature framing.
Only plain JSON data is accepted; accessors, custom prototypes, unknown fields,
non-enumerable/symbol fields and sparse/custom arrays are rejected. Parsing
returns detached data, so later caller mutation does not alter verified bytes.
Arbitrary JavaScript Proxies are outside the JSON input contract.

### Trust, references, replay and withdrawal

`verifyPublicRecord(value, { owner, nodeId, now, lastSequence?, catalog? })`
checks shape, caller-trusted identity, time, sequence, linked catalog and the node
signature. It returns the parsed record or a typed `PublicRecordError` with an
input-independent code/message. Existing `ProtocolError` and
its code catalog are unaffected. `signPublicRecord` validates shape/lifetime and
signature length; its injected signer must use the matching node key. Signer
failures retain their original identity. Signing does not establish discovery
trust or online status.

The caller supplies a trusted owner/NodeId association from its independent
identity policy (later 8004 owner-signed metadata/delegation integration).
**Copying owner/nodeId from an untrusted record into trust only proves
self-signing, not ownership, registration, delegation or non-revocation.**
This PR does not implement the registry, delegation or revocation.

For presence/withdrawal, `catalog` is required. Its identity must match, its
sequence must be earlier, its issue time must be no later, and the reference
cannot outlive it. `catalogDigest` is lowercase hex SHA-256 over the catalog's
**domain-prefixed signing bytes**, not its envelope/signature. A node-signed
reference authenticates that exact catalog content via the digest; catalog
shape/lifetime are checked even if supplied without its own envelope. This
does not say its model or retention claims are true.

Consumers must persist a high-water `lastSequence` per NodeId and atomically
verify/update it while merging concurrent sources. The optional field permits a
cold first observation; omitting it on later observations provides **no replay
protection**. Out-of-order lower sequences are rejected regardless of kind.
Do not reset the sequence on restart while retaining the same node key. Key
rotation/revocation is separate identity work. The functions keep no state and
cannot resolve concurrent updates for a caller.

A withdrawal is a signed tombstone for its referenced catalog. Retain the
high-water mark after expiry/withdrawal, suppress that catalog, and allow only a
higher-sequence **catalog** to reopen publication. Do not revive it with a later
presence for the withdrawn catalog. These cache/lifecycle actions are consumer
requirements, not implemented discovery behavior here. Retain old withdrawals
at least through the maximum catalog lifetime; do not discard replay state when
a presence expires. Cold clients can still be shown a replayed, unexpired older
record by a malicious source. Fresh presence means "seen recently", never that
a model is currently available or its contents have been verified.

There are no endpoint, IP, relay-token, engine-URL, buyer, prompt or payment
payload fields. Allowlisting prevents accidental inclusion of such fields; it
cannot prevent a malicious signer from encoding a secret/address in an allowed
identifier. Publishers and logs must still use public data only. No direct-route
IP privacy or Sybil resistance is established by a signature.

### Shared model catalog

`MODEL_CATALOG` / `resolveModel` live at `./models`. The canonical IDs are the
names in `MODEL_IDS` (`packages/protocol/src/constants.ts`). Aliases are exact
catalog entries. Matching is exact and case-sensitive; suffixes/quantizations
are not stripped. Unknown valid IDs are returned as `custom`; membership is
naming metadata, not proof of availability, model weights, a license or an
audit. Entries and aliases are frozen.

`reasoning` lists the levels a model supports (`levels`, in `REASONING_LEVELS`
order, plus `defaultReasoning`, one of them) from the closed set `off`, `low`,
`medium`, `high`; an on/off thinking switch is `off` and `high`.
`reasoning: null` means not verified from a primary model source or not mapped
onto the closed set yet. The per-model table and sources are in
`docs/configuration.md`. This catalog metadata changes no signed record or
golden vector.

`openWeights: null` means not verified from primary model/license sources in
this catalog. A nullable tokenizer similarly makes missing metadata explicit.
The pinned Qwen3 hybrid entries share the `qwen3-v1` metering profile and one
exact artifact set. `qwen3.6-35b-a3b` pins the `qwen36-v1` profile,
including its separate chat-template hash. `qwen4-35b-a3b` pins the `qwen4-v1`
profile from the repository's `tokenizer-compat/` directory, and its renderer
follows the model's reference encoder, which counts message text as data
([ADR 0082](../../docs/adr/0082-qwen4-control-segment-recount.md)). `deepseek-v4.1-flash-1214` pins the
`deepseek-v41-v1` profile, whose renderer follows the model's reference
`encoding.py` without pinning its Jinja port
([ADR 0080](../../docs/adr/0080-deepseek-v41-encoding-renderer.md)).
Metering-profile specifications own
renderer identity, artifact layout and certified output
capabilities ([ADR 0076](../../docs/adr/0076-metering-profile-tokenizer-pins.md)).
Every profile counts tool definitions, calls and results
([ADR 0079](../../docs/adr/0079-recount-tools-for-every-model.md)).
Node artifact preparation reads these pins and the inference adapter verifies
them; a pinned model is bought recounted, while an unpinned model uses
provider-declared usage. In particular, marketing names copied from the
website must not be treated as verified releases.

### Public golden vectors

`vectors/public-discovery-v1.json` fixes one catalog, one presence and one
withdrawal: exact domains, canonical JSON, complete signing-byte hex, SHA-256
catalog reference, public key and signatures. A separate one-shot Node/OpenSSL
oracle built and signed the records independently of the protocol helpers.
Only synthetic public material is retained. Tests check both Web Crypto and
OpenSSL, wrong domains, changed payloads and reordered JSON properties. These
are public discovery signatures, not signed payment authorizations.

## Seller HTTPS route proof

A seller can attach a separate Ed25519 proof to a signed v2 presence in the
`httpsProof` field of the compact POST body, immediately after `record`.
Older record parsers reject that additional member. The v2 catalog and presence retain
their existing fields, canonical bytes and signatures. The HTTPS origin is
public. It must be a canonical HTTPS DNS origin on the default port, without
credentials, a path, a query or a fragment. `parseHttpsOrigin` in
[`./https-peer`](src/https-peer.ts) defines the full hostname restrictions.

The node key signs the UTF-8 bytes of `gyblos/seller-https/v1\n` followed by
the canonical JSON for the selected mode. `presenceSignature` is the lowercase
hex signature of that exact v2 presence. The field carries the route signature
as 128 lowercase hexadecimal characters.

| Mode           | Signed object                                      | Proof value                 |
| -------------- | -------------------------------------------------- | --------------------------- |
| HTTPS          | `{origin, presenceSignature}`                      | `<origin>:<signature>`      |
| HTTPS and Iroh | `{irohAvailable: true, origin, presenceSignature}` | `both:<origin>:<signature>` |

Changing the prefix changes the signed object. The index and buyer verify
the presence against its live catalog, enforce its sequence and expiry, and
check the route signature with that same NodeId. A fresh presence requires a
fresh proof. An absent field retains the original Iroh publication format.
An invalid proof rejects the publication or listing. Route proofs do not
authenticate a connection or establish the owner's identity.

The [golden vectors](vectors/seller-https-v1.json) fix the exact bytes and
signatures of both forms. The [discovery contract](../../docs/discovery.md#transport-selection)
describes how callers request these proofs.

## HTTPS peer connections

The HTTPS adapter carries the same Gyblos service streams as Iroh. A peer
connection selects exactly one service from the [version matrix](#version-matrix).
The seller enables only services it composes. Its standard listeners exclude
the legacy HTTP bridge. Neither the seller's engine URL nor an OpenAI chat
request is a Gyblos peer handshake.

### Transport and connection proof

The buyer uses the verified origin on TCP 443. It validates public DNS
destinations and the server certificate for that hostname. Both peers require
TLS 1.3 and HTTP/2 (TLS ALPN `h2`). A TLS-terminating proxy would give each peer
a different exporter. The node identities are independent of the certificate.

On the connected TLS socket, each peer derives 32 bytes using the TLS exporter
label `EXPORTER-Channel-Binding` with an empty context. The peer signs the
UTF-8 bytes of `gyblos/https-peer/v1\n` followed by canonical JSON with exactly
these members.

| Member         | Value                                                         |
| -------------- | ------------------------------------------------------------- |
| `role`         | `buyer` for the initiator or `seller` for the responder       |
| `origin`       | The canonical public HTTPS origin                             |
| `buyerNodeId`  | Buyer's Ed25519 public key, 64 lowercase hex digits           |
| `sellerNodeId` | Expected seller's Ed25519 public key, 64 lowercase hex digits |
| `alpn`         | Gyblos service identifier, for example `gyblos/control/1`     |
| `binding`      | TLS exporter result, 64 lowercase hex digits                  |

The Ed25519 signature is encoded as 128 lowercase hexadecimal digits. The
[connection vectors](vectors/https-peer-v1.json) fix the signed bytes for each
role. Both sides derive the binding locally. Neither sends it as a header.

### HTTP/2 exchange

1. The first stream is a bodyless `POST /v1/peer/connect` with `END_STREAM`,
   scheme `https` and authority equal to the origin host. The buyer sends
   `x-gyblos-buyer-node`, `x-gyblos-alpn` and `x-gyblos-proof`. The seller
   verifies the buyer's proof for its own origin and NodeId and the selected
   service, then sends status 200 and its own `x-gyblos-proof`. The buyer must
   verify that signature for its expected seller before opening service streams.
2. Each bidirectional stream uses a new `POST /v1/peer/stream` on that same
   session, with the same authority and no handshake headers. The seller
   responds with status 200. The two directions carry the existing binary
   service framing in HTTP/2 DATA. A sender ends its half with `END_STREAM`.
   Stream cancellation aborts the exchange. Neither a successful handshake nor
   status 200 on a service stream proves a completed execution or payment.
3. A peer must refuse malformed proofs, repeated handshakes, unsupported
   services and application streams opened before authentication. A new
   connection requires fresh proofs even when it serves the same NodeIds.
   On an authenticated connection an admission refusal can use HTTP/2 GOAWAY
   with `NO_ERROR` and a bounded UTF-8 reason, either `busy` or `limit`, a
   space and the decimal wait in milliseconds. Other close data provides no
   evidence of an outcome. A refusal does not grant permission to bypass a
   seller limit on another route.

The connection has no independent payment state. The channel, request and
receipt identifiers used by each service retain their existing scope across
transports. A cut after possible dispatch requires the service's recovery
procedure. A second route cannot establish that a previous send was unprocessed.

## Control contracts and Iroh runtime

`./control-requests`, `./control-response`, `./control-framing` and
`./control-types` expose the free `gyblos/control/1` contract;
`./control-validation` exports `ControlError` and the bounded primitives that
core reuses. Requests are `{ version: 1, requestId, method, params }`; methods
are `catalog.get`, `presence.get` and `offer.request`. Catalog and presence queries
have empty params. Responses contain exactly one `result` or static typed `error`.
`matchControlResponse` binds every response (including errors) to the validated
request ID and, for results, its method before the buyer authenticates signatures.
`parseControlQuery` and `parseControlResponse` return detached validated values;
parsing a response alone does not authenticate its signed result.

### Model execution profiles

A model in a signed v2 catalog can have an optional `profiles` array.
Its entries identify alternative execution contracts. Each entry names a
complete profile. Implementations MUST NOT combine features from different
entries. This version executes `base-v1`, the existing control, pricing and
usage contract. It retains the existing free and paid transports.

- Without the field, the model serves the original contract. Both the offer
  query and signed offer omit `profile`, preserving existing bytes.
- An explicit list has 1 to 8 distinct ASCII names of at most 48 characters.
  The grammar is `^[a-z][a-z0-9]*(?:-[a-z0-9]+)*-v[1-9][0-9]*$`. Preserve
  the full list in its original order. Every name, including an unknown one,
  is covered by the node signature, catalog digest and presence reference.
- A buyer verifies the complete catalog before selection. A well-formed list
  without a supported profile excludes that listing from purchase. Invalid
  fields, invalid structure or an invalid signature invalidate the record.
  An unknown name never authorizes a feature, a price or a payment.
- For an explicit list containing `base-v1`, this buyer sends
  `params.profile = "base-v1"` on `offer.request`. The seller checks the
  selected listing, includes the choice in the signed offer's `profile` and
  binds the full request digest. The buyer verifies both digests and requires
  the exact choice. Missing, injected or mismatched selections cannot
  authorize execution. An unsupported choice fails before inference.
- Alternative profiles may be advertised alongside the base only if the
  seller honors the published base terms. Additional terms require an agreed
  representation. Base price, usage, terminal and receipt fields stay strict.
  `base-v1` permits independent negotiation of `cache_usage_v1` and
  `session_window_v1`. The buyer requests each option and the seller's
  signed offer confirms each one. The profile name alone enables neither.
  Upgrade catalog readers, including the index, before advertising the array.
  The built-in seller continues to publish the original shape.

### Buyer access

When a seller requires a buyer session it replies to an ordinary `offer.request`
with `CONTROL_BUYER_ACCESS_REQUIRED` and the same request ID. After matching
the authenticated peer and request ID the buyer sends one version 2 envelope
`{ version: 2, requestId, query, accessToken }` on the same ALPN. The inner
query is exactly the version 1 offer request with the same ID. The envelope
does not apply to catalog or presence. The buyer may remember this negotiation
for the same seller node and session. It never sends the refresh credential.
The seller checks the short-lived proof for the authenticated buyer node and
limits the signed quote to that proof's expiry. The signed offer includes
`buyerAccess: true` only for a verified request. The control request digest is
computed over the inner query. Responses retain version 1. The frame limits
below apply to the full envelope.

Each stream contains one uint32 big-endian byte length, canonical UTF-8 JSON and
EOF. `ControlFrameReader` publishes only at `finish()`; the caller must enforce
its absolute deadline, admission lease and EOF. Limits are 8 KiB requests,
64 KiB responses and depth 16. Unknown fields, duplicate JSON keys, noncanonical
numbers/encoding, extra frames and invalid UTF-8 are rejected. A malformed frame
may be closed without replying; error replies require a validated request ID.

`./public-v2` adds node-signed catalog/presence/withdrawal records, with reasoning
levels and separate v2 domains. `./offer-v2` adds owner-signed quotes binding the
complete request digest and exact buyer/model/reasoning terms. Public signatures
remain lowercase hex; private signatures remain Base64. V1 exports, domains and
vectors are unchanged.

**Session windows.** For a paid request without tools, a buyer can add
`session_window_v1` to the private options list. The built-in buyer requests
cache measurement first when space is limited. A compatible seller may accept
the window only for a paid offer with recounted usage. The signed offer must
include both the option and an integer `blockWindow` from 2 to 500, or omit
both. An unsolicited window or a tool request with an accepted window fails
buyer validation. Existing buyers can keep their sequential sessions, and
new buyers use the sequential path if the seller omits the option. See
[session block checkpoints](#reusable-session-block-checkpoints-v6).

An offer query may carry `params.promoCode`, a promo token from `./promo-code`:
`gyblos-promo-v1.<base64 payload>.<base64 signature>` signed with the seller
owner's Ed25519 key over the domain `gyblos/promo-code/v1\n`, payload
`{version: 1, owner, nonce, expiresAt, discountBps}` (golden vector
`promo-code-v1.json`). Because the complete query is hashed into the signed
offer's `requestDigest`, the code is bound into the quote; the quoted prices are
the catalog prices discounted by `discountBps` (10,000 is 100% off). Sellers
before this field reject such queries with `INVALID_CONTROL_REQUEST`; a buyer
sends it only when it has one configured. V2 cache/sequence namespaces must be distinct from v1;
presence and withdrawal references cannot cross versions. V2 time validation
accepts a record or quote issued up to `CONTROL_LIMITS.clockSkewMs` (5 s) ahead
of the verifier's clock (`issuedAt > now + 5000` is rejected), because real
machines differ by hundreds of milliseconds and a remote record issued an
instant earlier would otherwise look future-dated. Expiry gets no grace
(`expiresAt <= now` is rejected), so a quote is never usable past its signed
lifetime; the tolerance only lets it be accepted up to 5 s before the verifier's
clock reaches its issue time. V1 retains zero tolerance. Seller admission
compares the seller's own quote with the seller's own clock and keeps zero skew.

V2 prices are **atomic asset units per million tokens**, with the explicit
`inputAtomicPerMtok` and `outputAtomicPerMtok` fields in public listing pricing,
private offer prices and request price ceilings. Public pricing has
`unit: "million-tokens"`; v1 retains its `"token"` unit and `inputAtomic` /
`outputAtomic` keys. The previous per-token v2 shapes and mixed representations
are rejected, never guessed from values or converted after signature verification.
This is an intentional update of the v2 family; v1 wire bytes,
APIs, signing domains and vectors remain unchanged. Existing v2 records must be
reissued with the explicit fields and fresh signatures/digests. Rollout must not
reuse old retained catalogs as if their prices had the new unit; normal sequence,
cache and withdrawal rules remain in force.

For complete usage at the two base rates, `@gyblos/core/pricing-v2` computes exactly
`ceil((inputTokens * inputAtomicPerMtok + outputTokens * outputAtomicPerMtok) / 1_000_000)`.
Round **once over the combined weighted total**, not separately for each side or
stream chunk. Zero weighted usage costs zero; a positive fraction rounds up to
one atomic unit. Counts are nonnegative integers bounded by the existing public
context-token limit; canonical decimal rates and the resulting charge are
bounded by the existing unsigned 64-bit atomic limit. Arbitrary-precision integer
intermediates may exceed u64 when the final result fits; overflow of the final
charge is a static typed limit error, never truncation or floating-point rounding.
This helper is pure policy. Paid execution separately applies combined rounding,
caps the amount at the authorized ceiling, and charges zero if no output was
delivered or the output count is zero.

**Negotiated cache reads.** The buyer may include `cache_usage_v1` in the
existing private request option list. Only a seller that returns this name in
the signed offer may use the extended contract. The request digest covers the
requested option and any separate ceiling. A seller cannot add the option on
its own. The public catalog always has two prices. Peers without agreement
exchange the original result and price shapes.

With this option the request ceilings and the signed quote prices may include
`cachedInputAtomicPerMtok` between zero and the normal input rate. Omission
uses the input rate. The buyer checks the effective signed price against the
effective ceiling even when a discount disappears. Reserve at the normal
input price. For `C` measured reads, replace the input term above with
`(inputTokens - C) * inputAtomicPerMtok + C * effectiveReadRate`.
Discounts apply before that calculation. Output is unchanged and the sum still
rounds up once. A partial block cannot promise a later discount. Before seal
its approval uses the minimum input rate and only verified output. The final
block binds the available measurement. For an answer cut before the engine
reports its reads, a quoted read price makes that count the whole input, on
channels and on welcome credit, so the cut answer costs the input at the read
price plus the delivered output.

The optional terminal field `usage.cachedInputTokens` is an integer in
`[0, inputTokens]`. Zero means measured zero. The whole input can also mean an
answer cut before a measurement, as above. Omission means unknown and
charges ordinary input. Writes count as ordinary input. A receiver rejects
unsolicited or out-of-range counts. Signed free and channel receipts can
include the same subset and channel receipts may include the quoted read
price. Receipt verification checks the signed terms and observed count.
Physical reuse remains an engine assertion. See the
[quote vector](vectors/control-v2-cache.json), [free receipt](vectors/receipt-measured-cache.json)
and [channel receipt](vectors/receipt-cache-v2.json).

A negotiated welcome-credit use and reservation bind the effective price as
`cachedInputUsdMicrosPerMillion`. Their signing domains are
`gyblos/free-credit-use/v3` and `gyblos/free-credit-reserve-cache/v1`,
respectively. The signed `gyblos/free-credit-report/v3` report includes
`cachedInputTokens` with an integer or explicit `null` for unknown. As with
the original domains, each prefix ends in a real LF. The optional rate on the
stored reservation determines the required report shape. A legacy hold still
requires a v2 report without this field. A report with the wrong shape never
settles either kind of hold. See the [credit vector](vectors/free-credit-cache.json)
and [migration order](../../docs/free-credits.md#upgrade-an-existing-credit-service-for-cache-reads).

USDC-per-million configuration prices map exactly to atomic-per-million rates
by multiplying by 1,000,000 (at most six decimal places); there is no division
by token count during this conversion. Seller startup advertises configured v2
rates plus the protocol fee. Selector weights
compare the same per-million rate sums (without charge rounding); its minimum
paid budget covers the once-rounded cost of one input and one output token.
A quote's total budget remains a ceiling, not a promise that an unknown prompt
and the requested output fit within it.

Version mapping: the `gyblos/control/1` ALPN (control version 1) carries v2
records and offers; `gyblos/http/2` is a reserved future identifier, not a
supported paid ALPN. The pure policy
in `@gyblos/core/control-quotes` (`createControlQuote` for sellers,
`acceptControlQuote` for buyers) verifies caller-trusted identities, catalog and
request terms. It does not carry v1 payment checks (payTo distinct from
owner/feePayer/authorizer, capability and metering requirements); paid execution
admission enforces its own checks. Its caller supplies
engine/readiness snapshots and increments readiness generation when those
change; no engine or payment adapter runs here.
Free quotes can be consumed by the separate free-execution service described
below. Quote creation remains stateless: only execution admission consumes the
single-use identifier. A quote is not a reservation, wallet proof or payment
authorization.

`@gyblos/core/control-admission` supplies caller-owned connection/query leases
with a monotonic fake-clock-testable policy. The node runtime admits before
buffering/parsing, aggregates peers across connections, checks leases on input
and before publishing, releases in every terminal path, and enforces SDK
connection/stream limits. A full peer table evicts the least recently touched
entry with no open connection or query; it refuses only when every entry is
active. No timer, endpoint or registry lookup starts on import.
`CONTROL_CAPACITY` is a separate per-ALPN budget for control
streams, applied after the shared transport-iroh endpoint admission and its
configured transport connection/peer limits, so a control connection must pass
both. These values are initial safeguards, not measured production capacity.

The shared `TRANSPORT_LIMITS` currently allow 8 established connections (per
NodeId, 1 control and 1 data connection) and 2 active requests globally, 1 per
NodeId; these stricter endpoint
limits apply before the control limits (32/4 connections and active queries).
Connection-open attempts share a 60-second fixed window: 256 globally, 32 per
source address before validation and 30 per authenticated NodeId. Disconnecting
does not reset rate debt. Unknown/invalid attempts consume the pre-auth budget;
active handshakes retain their pending slot until native work settles.

Each control stream has a 10-second absolute deadline including the complete
frame and EOF, signing and response write. Control connection inactivity is
10 seconds; the shared pre-ALPN handshake timeout remains 30 seconds. Request
receive windows are bounded; oversized lengths are rejected before requesting
the body. A rejected or timed-out stream closes its connection; no queue or
late response is published. The buyer keeps ownership of each pending native
dial until it settles, closing any late connection after cancellation; the
request rate limits how many can be pending. The clients of
one buyer endpoint share one connection for each seller: their queries take
turns on it in arrival order, inside the rate the seller accepts, and the wait
counts against each query's own deadline.

The seller registers `gyblos/control/1` alongside the configured execution
channels. Control requests never forward to an execution channel. Catalogs map the startup-cached, warmed engine identity explicitly
to its public model; only the offer's reasoning levels that its engine implements are
announced. Busy/readiness state is observed from normal inference lifecycle,
without querying or loading an engine on the control channel. Catalog and
readiness expire at the existing warmup deadline; restart is required to
refresh them. Quotes neither consume nor reserve capacity.

`@gyblos/buyer/control` exposes `connectBuyerControl`, `getCatalog`,
`getPresence` and `requestOffer` for one independently chosen/trusted seller.
It binds the authenticated NodeId, configured relay policy, public signatures,
catalog digest/sequence and exact quote terms using `acceptControlQuote`.
This control client alone does not perform seller selection or execution.
Closing the client closes its connection, not the caller-owned endpoint.

`vectors/control-v2-mtok.json` fixes request framing/digest, all three public records
and owner-signed offer bytes using an independent Node/OpenSSL oracle. Only
synthetic public keys/signatures are retained. The historical `control-v2.json`
is retained unchanged to verify rejection of the previous per-token v2 shape.
The control contract and its admission, framing, trust and rollout constraints
are described in this section. Broader discovery choices remain proposed; see
[discovery](../../docs/discovery.md) and [limitations](../../docs/limitations.md).

### Seller policy declaration v1

A seller can add a `Gyblos-Seller-Policy` header to a signed v2 catalog
publication. Its value is `<signature>:<policy>` with a maximum length of 8192
ASCII characters. The signature is 128 lowercase hexadecimal characters.
The policy is canonical JSON with exactly `maxConcurrentRequests` and
`offers`. The latter has one entry per model in catalog order. Each contains
exactly `maxConcurrentRequests` and a boolean `acceptsGyblosCredits`. Counts
are positive safe integers and each model limit is at most the shared limit.
The implementation's local configuration ceiling does not constrain readers.

Use the catalog's Ed25519 NodeId key. Sign the UTF-8 bytes of
`gyblos/seller-policy/v1\n` (one final line feed) followed by canonical JSON
of `{"catalogSignature":"<signed v2 catalog signature>","policy":<policy>}`.
Verify the signed catalog first, then the declaration, which expires with the
catalog. An absent, invalid or mismatched declaration leaves policy unknown
and the catalog usable. The optional `policy=1` sellers query requests the raw
header value as `policy` alongside the catalog and presence. The signed records,
their domains, ordinary query and channel limits retain their existing format.
The declaration conveys no credit authorization or instantaneous availability.

`vectors/seller-policy-v1.json` fixes the signed catalog, policy, signing bytes
and detached signature for independent verification.

### Seller release declaration v1

A seller may send a `Gyblos-Seller-Version` HTTP header with a signed v2
presence. The header value is `<version>:<signature>`. The release is an ASCII
semantic version of at most 64 characters (no leading `v` or build metadata).
The signature is exactly 128 lowercase hexadecimal characters. Sign the UTF-8
bytes of `gyblos/seller-version/v1\n` (the final character is a line feed)
followed immediately by canonical JSON of
`{"presenceSignature":"<hex signature of the signed v2 presence>","version":"<release>"}`.
Use Ed25519 and the same NodeId key as the presence. Verify both signatures
and the presence's ordinary admission rules before attributing the release.
Missing, invalid or mismatched declarations leave the release unknown. The
declaration expires with its exact heartbeat. The signed presence body and its
domain remain unchanged, so older indexes can ignore the extra header.

`vectors/seller-version-v1.json` fixes the presence, release, signing bytes and
signature. To reproduce with an independent Ed25519 implementation, use the
publicly specified TEST 1 key from RFC 8032 section 7.1. Sign the supplied
presence record under the v2 presence domain, then sign the declaration bytes
above. Both computed signatures must match the vector.

## Buyer session node proof

For each device poll, refresh, RPC token request and credit request send `nodeProof`, a 64-byte
Ed25519 signature in lowercase hex. Sign the UTF-8 bytes of
`gyblos/buyer-session-proof/v1\n` (ending with one LF) followed by canonical
JSON of `{ buyerNodeId, route, token }`. The node ID is the 32-byte Ed25519
public key in lowercase hex. Use the exact route `/v1/sessions/complete` with
its device token. Use the refresh token for `/v1/sessions/refresh`, `/v1/sessions/rpc`,
`/v1/credits/status` and `/v1/credits/claim`. A status proof cannot authorize a claim.
Both credit routes include `offerDigest` in the signed object. This is lowercase
hex SHA-256 of canonical JSON over `claimCap`, `grantTtlDays`, `grantValueUsdMicros`,
`minAccountAgeMonths`, `models` and `designatedSellers` in release order. Both tokens are 32 bytes in lowercase hex. The issuer looks up
the expected public key from the stored challenge or session and verifies
before use. The same challenge proof may be used for pending polls until
consumption or expiry. A rotated token needs a new signature. The proof carries
no time or nonce, and RPC and credit routes do not rotate the refresh token. Each signed
request body stays valid until that refresh token rotates or expires. Keep it
as private as the refresh token. Access credential encoding is unchanged.

## Free credit tokens, version 2

`@gyblos/protocol/free-credit` defines the signed tokens of the free signup
credit service (`apps/free-credits`; see `docs/free-credits.md`). A grant token
is `gyblos-credit-v2.<payload>.<signature>` and a claim token is
`gyblos-claim-v2.<payload>.<signature>`. Each payload is the base64 of the
canonical JSON of its value, and each signature is the base64 of a 64-byte
Ed25519 signature over the domain string followed by that canonical JSON. The
domains are `gyblos/free-credit-grant/v2\n`, `gyblos/free-credit-claim/v2\n`,
`gyblos/free-credit-use/v2\n`, `gyblos/free-credit-reserve/v2\n` and
`gyblos/free-credit-report/v2\n`, so a signature for one never verifies as
another. A parser refuses a token with other than three segments, a payload that
is not strict base64 or not exactly its canonical JSON, or a signature that is
not 64 bytes. `vectors/free-credit-grant-v2.json` pins the grant signing bytes
and a token, made with a synthetic RFC 8032 test key.

A claim binds the numeric GitHub account id, account creation and issue times in Unix milliseconds and buyer node address. The buyer auth issuer signs the boolean `claim` and the same `offerDigest` as the buyer proof together with those fields. A status query sets it to false and cannot allocate a grant. No GitHub credential is included.

A grant binds a buyer to an initial value in USD micros. The Worker enforces the stored expiry at reservation time.
Use and reserve sign the same grant id, use id, seller, model id, input and
output rates per million tokens in USD micros and maximum debit in USD micros.
The report signs the use id, seller and separate input and output token counts.
See [the Worker contract](../../docs/free-credits.md#budget) for settlement.

## Free inference execution v4

`@gyblos/protocol/free-execution` and `./free-execution-framing` define a
non-streaming execution contract for previously verified signed free quotes.
The seller registers this ALPN only for its configured free offer, composing
quote authentication, token admission and its pinned engine. The protocol
helpers alone do not enforce state or execute work. Buyer wiring is separate;
no v2 payment path is enabled.

### Changes from free execution v3

Version 4 makes the seller serve whole conversations and replaces version 3 on
both free ALPNs; the two versions do not coexist (there were no users before
the seller beta). A v3 peer facing a v4 peer fails ALPN negotiation, before any
prompt byte is sent.

- ALPNs `gyblos/free/4` and `gyblos/free-stream/4`, `version: 4` and request
  digest domain `gyblos/free-execution-request/v4\n`.
- The request shape is unchanged; the seller now serves a conversation: an
  optional `system` message first, then turns alternating `user`, `assistant`,
  from and ending with `user`, each with non-empty text (every engine template
  accepts that; a buyer merges consecutive turns of one role first). Content
  the model's template cannot carry is refused as unsupported. Any other shape is still
  refused with `FREE_EXECUTION_UNSUPPORTED` before generation.
- Message content may total 256 KiB (was 64 KiB) and a request body 384 KiB
  (was 128 KiB); a stream may carry 32768 events (was 4096). The output text
  and response bounds are unchanged.
- There is no fixed token maximum: the offer's answer limit (refused at quote
  time) and the model's context bound `maxTokens` (see Seller runtime scope);
  the 256 KiB output text bound still applies.
- Paid execution v1 keeps its bounds (64 KiB input, 136 KiB requests, 4096
  stream events) and one user message.
- Vectors move from the `-v3.json` files to `free-execution-v4.json` and
  `free-stream-v4.json`, derived by an independent Python oracle that first
  reproduced the v3 vectors; the quote envelope and its signature are unchanged.

Version 3 added the `FREE_EXECUTION_SELLER_CANNOT_CONTINUE` terminal code (an
admitted generation stopped on an engine failure) with its `reason` and
`delivered` fields. Receipt exchange uses its own channel.

### Separate execution channel

The ALPN is **`gyblos/free/4`**. Reusing `gyblos/control/1` would break its
no-prompt/no-engine invariant, mix long-running inference with short discovery
queries and make their independent admission budgets ambiguous. A separate
ALPN preserves that boundary and permits separate execution admission under the
same endpoint limits. `gyblos/http/2` remains reserved and unregistered.

An existing `SignedOfferV2` still signs `protocol: "gyblos/http/2"`: this is the
unchanged quote-family marker, **not an instruction to dial or register that
reserved ALPN**. For an ordinary free request, only an authenticated offer with both atomic-per-million
prices `"0"` and `maxAtomic: "0"` is eligible for the explicitly free channel.
Never rewrite/re-sign the quote, strip its terms or convert it to v1. Paid
quotes are refused even when the buyer declares a zero budget elsewhere.

The optional `credit` extension on complete and streaming requests carries exactly `grant`
and `useSignature`. The request digest covers both. A legacy peer rejects
the extra field. The extension requires a priced, nonzero-budget quote. Both peers reconstruct the credit use
from the grant ID, quote request ID, seller node key in base58, selection model
ID, both quoted rates and maximum in USD micros. With `cache_usage_v1`,
the use also includes the effective read rate under the v3 domain specified
above. Without it the original v2 use is unchanged. The buyer node signs the use.
Its public key must match the grant and the authenticated peer. The designated
seller signs the same use for the credit Worker, which verifies the grant,
both signatures, expiry, model, seller and remaining budget. The seller must
receive a matching reservation before generating. No wallet authorization,
channel or paid receipt participates in this extension.

### Request and response

One bidirectional stream carries one request and one complete response, each
with a four-byte big-endian unsigned body length, canonical UTF-8 JSON, then
send EOF. A receiver processes nothing until the full body and EOF arrive.

Request fields (required unless marked optional; unknown fields at every level are rejected):

- `version: 4`, and `requestId` equal to the quote's validated 128-bit lowercase
  hexadecimal requestId. A fresh execution identifier cannot make a quote reusable.
- `quote`: the unmodified seller-signed `SignedOfferV2` envelope.
- Optional `credit` for welcome requests only, as defined above.
- `input`: `messages`, `selection`, `reasoning`, `maxTokens`. `selection` is the
  quote's exact public `{modelId, variant, quantization}`; the quote already
  binds its internal engine `model` description. Neither identifier is an
  arbitrary engine URL or upstream model override.
- `messages`: 1–1024 text-only objects with exactly `role` and `content`. Roles
  are `system`, `user`, `assistant`; multiline/empty content is representable
  on the wire. The seller serves a conversation: an optional `system` message
  first, then turns alternating `user`, `assistant`, from and ending with
  `user`, each non-empty.
  Tool turns are described below; attachments, remote URLs and streaming
  options are not supported. A wire role does not imply a particular engine implements it:
  the seller must refuse unsupported input before generation, without silently
  flattening messages or downgrading reasoning.
- `maxTokens` is a positive safe integer no greater than the signed output
  maximum or model context. The engine-specific input token count plus the
  requested output maximum must fit the quoted context before generation.
- Optional tool calling uses the common grammar below. Active session v4 also
  accepts it with its own bounds (see [common execution](#active-common-tool-aware-execution)):
  - `input.tools`: 1–128 `{name, description?, parameters}`. `name` matches
    `[A-Za-z0-9_-]{1,64}` and is unique; `description` is non-empty text up to
    8 KiB; `parameters` is JSON text (up to 64 KiB) holding one JSON object, the
    tool's JSON Schema. JSON values travel as text so signing and digests never
    reorder keys or round numbers.
  - `input.toolChoice`: `auto`, `none`, `required` or `{name}` naming one of
    the tools; it requires `tools`.
  - An assistant message may carry `toolCalls`: 1–32 `{id, name, arguments}`,
    `id` printable ASCII up to 64 characters and unique in the turn,
    `arguments` JSON text holding one object. Its `content` may then be empty.
  - A message `{role: "tool", content, toolCallId}` answers one call; its
    content may be empty.
  - With tools or tool turns, the conversation is an optional `system` message,
    then a `user` turn; an `assistant` turn follows a `user` turn or the
    results of every call of the previous assistant turn; each call is
    answered exactly once by the results right after it; a `user` turn may
    follow the results; it ends with a `user`
    turn or with results. Tools and tool JSON count against `inputBytes`.
  - A buyer that will offer tools sets `tools: true` in its quote request
    (`params.tools`); a seller whose offer cannot serve tools refuses it with
    `CONTROL_TOOLS_UNSUPPORTED`. The signed offer is unchanged. A seller that
    receives tools for an engine without tool support refuses the execution
    with `FREE_EXECUTION_UNSUPPORTED` before generation.
  - A buyer may send its estimate of the request's input tokens in its quote
    request (`params.inputTokens`, a positive integer; only the size, never the
    text). Every candidate asked receives it, so the reference buyer rounds it up
    to a multiple of 1024. A seller that has measured its engine's prompt
    reading speed refuses
    a request it would not finish reading with 15 seconds left before its
    engine deadline, with `CONTROL_TOO_SLOW_TO_READ`. A seller that has not
    measured yet quotes it. The signed offer is unchanged. Sellers before this
    field refuse such quote requests with `INVALID_CONTROL_REQUEST`; when the
    seller itself sent that error, a buyer repeats the quote request once
    without `inputTokens` and counts only the second answer. A buyer omits the
    size for the seller that answered the conversation's previous turn less than
    4 minutes ago, whose prompt cache likely still holds most of it.

Success response:
`{version: 4, requestId, requestDigest, result: {text, usage: {inputTokens, outputTokens}, finishReason, toolCalls?}}`.
With `cache_usage_v1`, usage may also include the measured subset
`cachedInputTokens`, including a reported zero.
Usage contains non-negative safe integer counts under the public context bound;
output must not exceed the requested maximum, and combined usage must fit the
quoted context. `finishReason` is `stop`, `length` or `tool_calls`; a result
has `toolCalls` (same shape as above, the seller naming each call) exactly when
`finishReason` is `tool_calls`, and its text may then be empty. A stream
delivers only the visible text as deltas; the calls arrive whole in the
terminal result. Receipts and telemetry record `tool_calls` as `stop`. Empty text/zero counts are
representable; usage is reported evidence, not a cryptographic proof of work.
There are no fragments or buyer-visible streaming in this version.

Failure response uses exactly the same header and
`error: {code, reason?, delivered?}`, never `result` as well. Codes are the
closed `FREE_EXECUTION_CODES` catalog: invalid, version, limit, binding,
signature, expired, wrong peer, replay, not-free, daily-cap, buyer-cap,
unsupported, busy, engine-unavailable, timeout, cancelled, internal and
seller-cannot-continue. Messages, provider errors and input contents are never
reflected.

Shape rules, checked by `parseFreeExecutionResponse` without context:

- `reason` is present if and only if the code is
  `FREE_EXECUTION_SELLER_CANNOT_CONTINUE`, and is one of
  `FREE_EXECUTION_STOP_REASONS`: `quota_exhausted`, `rate_limited`,
  `engine_unavailable`, `engine_interrupted`, `engine_timeout`,
  `engine_invalid_response`. `ENGINE_ERROR_STOP_REASON` maps each uniform engine
  error to one reason. An upstream authentication failure and a request the
  provider rejects are both reported as `engine_unavailable`: neither the
  credential state of a seller's provider account nor the rejection is revealed
  to buyers. The seller keeps the exact engine code locally.
- `delivered`, when present, is exactly `{outputTokens}` with a safe integer
  from 1 to the public context bound (`PUBLIC_RECORD_LIMITS.maxContextTokens`),
  and appears only beside `FREE_EXECUTION_SELLER_CANNOT_CONTINUE`.

Context rules, checked by `matchFreeExecutionResponse(response, request, mode)`:
a complete response (`mode` `'complete'`, the default) never carries
`delivered`; a streaming terminal (`'stream'`) may, and its `outputTokens`
must not exceed the request's `maxTokens`. The streaming rule for when
`delivered` is required is under free streaming execution below.
`delivered.outputTokens` is the seller's recount of the text it already
delivered; like all usage it is reported evidence, not a proof of work. Free
admission still keeps the full conservative debit after any engine failure.
If framing/structure is invalid and no complete validated request is available,
close the stream; do not invent or echo an unvalidated correlation identifier.
In the current seller, structural parse failures (including version, binding
and not-free failures) close the stream before a reply header exists. Those
error codes are eligible for a reply only if raised after successful parsing;
the error catalog does not promise every rejection has a wire response.

`requestDigest` is SHA-256 of UTF-8
`"gyblos/free-execution-request/v4\n" + canonicalJson(validatedRequest)`.
It includes the signed quote and the complete chat input, and is distinct from
the quote's prompt-free control request digest. The buyer matches requestId and
this digest before acting on either an error or a result. Responses are bound
to the authenticated seller connection. Independent usage receipts are defined
but not yet emitted; they do not change response authentication.
`FreeExecutionError.remote` defaults to false for local checks. A matched
remote error also exposes its `reason` and `delivered`.
`matchFreeExecutionResponse` sets it to true only for a parsed error whose
requestId and digest match; it is local metadata, never a wire field. This
flag does not authorize fallback or retry after any prompt bytes were sent.
The exported `FreeChatMessage` type and `buildFreeExecutionRequest` helper
build a detached request from the quote's selection/reasoning. Building does
not authenticate/consume a quote, flatten chat or change its model.

### Bounds and admission obligations

Request JSON bodies are at most 384 KiB and response bodies at most 1 MiB.
Message content totals at most 256 KiB of UTF-8; result text at most 256 KiB.
The body limit also includes JSON escaping and the quote envelope, so text
below its own bound can still exceed the frame bound. A response containing
256 KiB of control characters can JSON-escape beyond 1 MiB; the seller returns
a bounded `FREE_EXECUTION_LIMIT_EXCEEDED` error instead of publishing that result. Lone UTF-16 surrogates
are invalid. Framing reuses the canonical codec's depth limit 16 and strict
UTF-8, duplicate/noncanonical-key/number rejection, EOF, no trailing bytes and
no additional-message rules. Reject an excessive length before body allocation.

Transport integration must apply shared endpoint `TRANSPORT_LIMITS` and
connection-open rates **before** separate execution admission. Do not borrow
or bypass control's independent `CONTROL_CAPACITY`. Preserve the existing
inference ingress/egress bounds (`IROH_DEADLINES`) and absolute inference
request deadline (`TRANSPORT_TIMEOUTS.requestMs`, currently 180 seconds) from
stream acceptance; the 10-second control-query total is not an inference
budget. No unbounded queue, late response or fallback after sending any prompt
bytes is allowed, including timeout, disconnect and unknown completion.
Cancellation must not release active engine work early if native cancellation
has not actually settled. These are integration requirements, not a claim that
this protocol-only PR enforces socket deadlines or resource admission.

### Quote authentication, replay and free caps

For an ordinary free request, the seller verifies its own configured owner and
NodeId against the quote and verifies the owner's signature; enforces zero
clock skew (`issuedAt <= now < expiresAt`); matches authenticated Iroh peer to
`buyerNodeId`; checks free prices/budget, exact selection/reasoning and token
limits; then enforces one-use replay admission and the configured free caps. A
request whose selection no free offer of the seller serves is refused with
`FREE_EXECUTION_UNSUPPORTED` first, before these checks and without engine
work; the catalog already makes the served selections public.
Expiry must be checked again immediately before admitting generation after any
asynchronous validation. Expiry after admission does not extend the execution
deadline or authorize a second request.

The replay key is `(seller NodeId, buyerNodeId, requestId)`. Atomically consume
it before starting the engine and retain it through the quote's expiry, even
if the engine fails, the client disconnects or the response is lost. A full
replay table rejects new work rather than evicting unexpired entries. Parsing
and signature verification helpers are stateless and **do not consume** it.

The handler takes caps from the prepared `SellerCatalogOffer` free branch,
not from the client or a second configuration read. Enforce
`caps.dailyTokenCap` first, then `caps.perBuyerCap`, in total input plus output
tokens per UTC day. Key the offer budget by stable configured offer identity
within the seller (including model selection), not a renewing catalog digest
or requestId. Per-buyer accounting additionally keys by authenticated NodeId;
it is best effort because NodeIds are free to create.

Concurrent admission must atomically reserve a conservative input-token count
plus the output maximum against both caps before generation; reconcile actual
usage only when trustworthy and retain a conservative debit for uncertain work.
Insufficient cap rejects without generation. Midnight rollover must not erase
reservations held by running requests. Caps may be in memory for the MVP: restarting resets them and can permit
extra free work. Replay must still remain single-use through expiry across
restart: persist consumed identifiers, or reject every quote issued at or
before a new startup barrier (including the same clock tick) and issue only
newer quotes. An in-memory replay table alone is insufficient. The caps reset
limitation must be disclosed in seller wiring; counters are neither a durable
daily guarantee nor Sybil resistance.
No handler path may call payments, the facilitator or v1, including failures.

### Compatibility and rollout

`vectors/free-execution-v4.json` pins the independent Node/OpenSSL quote
signature, request canonical bytes/domain digest, request framing and
success/error/seller-cannot-continue response framing. Its request (a system
message and a user message) digest, canonical bytes and frames come from an
independent one-shot Python oracle that first reproduced every v3 vector; the
oracle is not committed. The v1 vectors,
control v2 vectors and their domains remain unchanged.
Each protocol change ships the contract first, then the seller, then the buyer.
Free offers use their own handler and caps; priced offers use reusable channels. Acceptance covers publication → discovery → selection → free quote →
execution → answer using an in-process index and synthetic engine, including
replay, expiry, wrong peer, exhausted caps, engine failure and no fallback once
prompt transmission begins. Real engines, off-host or production runs require
separate founder authorization. Free streaming and paid sessions
are separate channels; see their runtime documentation for scope and limits.

### Seller runtime scope

`packages/core/free-admission` owns one bounded seller-wide ledger (single use,
concurrency and distinct buyers per UTC day across all free offers) and each
offer's token budget; `packages/node/free-router` sends a request to the offer
whose selection its quote names; `packages/node/free-execution` composes
signature/peer/time checks with that offer's listing and engine;
`packages/transport-iroh/free-server` owns the framed data stream.
`seller-transport` connects those pieces once at startup. Renewing public
records never recreates the ledger or token counters.

The engines serve a conversation with reasoning `off`. The pinned Ollama
adapter renders it with the pinned Qwen3 template's no-tools, thinking-off
branch (a lone user message exactly as before), or its tools branch when tools
or tool turns are present: the tools block in the system turn, calls as
`<tool_call>` JSON and results as `<tool_response>` in one user turn, byte for
byte as the public template renders them (`toolChoice: none` leaves the tools
block out; `required` and a named choice cannot be forced and act as `auto`).
The adapter reads well-formed `<tool_call>` blocks naming offered tools back
out of the output and keeps anything else as text. The recounted meter counts
tools in the input and a result's calls as the template writes them. The
OpenAI adapter sends the messages as they are (calls as `tool_calls`, results
as role `tool`) and the Anthropic adapter sends the system message as its
`system` field, calls as `tool_use` blocks and a run of results as one user
turn of `tool_result` blocks. Other shapes are refused with `FREE_EXECUTION_UNSUPPORTED`
before generation; no message flattening occurs. `maxTokens` may not exceed the
offer's answer limit (`free.max_output_tokens` in config.toml, 4096 by default
and at most 32768; quotes beyond it are refused) and, with the templated input,
must fit the model's context (a free Ollama offer's `engine.context_tokens`,
8192 by default and at most 32768). The engine deadline grows by 25 ms per
requested token past 128, up to 170 seconds; a paid request with tools may pass
that ceiling once its engine has begun to answer. Input and output
are recounted with the pinned tokenizer over the same rendered conversation,
rather than trusting engine-reported usage for cap refunds. Admission reserves
templated input plus maximum output, refunds only a successfully recounted completion that was not cut by length and keeps the
full debit for a cut answer, engine errors, cancellation or uncertain work. UTC-day counters
reset on restart; per-buyer counters are best effort. The in-memory replay table
is bounded at 4096 live identifiers and the seller's daily buyer table at 1024
entries by default (`[limits] max_free_buyers_per_day`).
Capacity exhaustion refuses new work without evicting unexpired accounting.
A startup-time barrier rejects quotes issued at or before startup, including
the same millisecond; backward clock movement during a process fails closed.
This assumes a trustworthy wall clock across restarts, as does the seller's
zero-skew admission of its own quotes.

Native ingress, generation and egress share endpoint request admission. A
read, engine or writer ignoring cancellation retains its request permit until
actual settlement. Timeout closes the connection and suppresses late output.
The seller never registers HTTP over Iroh. The free-configured seller starts no
facilitator, does not check the devnet payment program or load the auxiliary
payment signers, and advertises only control and free ALPNs. Transport allows one control connection, one data connection and one top-up connection per
authenticated peer at a time (the global connection pool and the per-peer
request quota stay shared). A new paid connection from the same authenticated
peer closes and replaces its previous paid connection with its first request,
when no request is being served on the previous one, or when that peer has
already sent a stop notice for the request being served. Until then the new
connection waits, for up to 30 seconds, and the previous one keeps working. At
most four connections per peer and eight in total wait; one more replaces the
previous one at once
([ADR 0078](../../docs/adr/0078-a-connection-takes-over-with-its-first-request.md)).
Any other request in progress keeps its connection and the new one is refused. When every request place is taken, or one is not free within 2.5
seconds, the seller answers `PAID_EXECUTION_BUSY` to an execution and
`PAYMENT_SESSION_BUSY` to any other session request, keeps the connection open
and runs nothing. The one exception is the buyer's signature for an answer, or a
part of one, that the seller already delivered: the seller checks it in memory
against the bill that waits for it and then accepts it without a request place,
at most as many at once as requests it answers at once and one for each buyer. A
stop connection is accepted only while the seller is running a request of that
peer or that request waits for its turn. It replaces the same peer's previous
stop connection and takes no place in the global connection pool, so a buyer can
stop its own answer when the pool is full. A top-up connection is accepted only
while that peer has an open session channel, and takes no place in the pool
either. When the pool is full and another connection arrives, the seller closes
the one that has been quiet longest, if it has been quiet for at least one
second. A connection with a request in progress, or with a bill that waits for
the buyer's signature, is never closed for that reason. A buyer whose connection
was closed opens a new one for its next request.
The buyer still closes its control connection
before dialing the data channel; the separate data allowance covers the moment
when the seller, over a relay, has not yet observed that close.

Synthetic service tests, bounded-stream tests and native loopback execution
cover this seller slice. No real engine, devnet, deployed index, production
startup or full publish-to-answer lab acceptance is claimed by these tests.

### Free streaming execution v4

`gyblos/free-stream/4` is a separate execution ALPN. It reuses the unchanged
`gyblos/free/4` request and its digest domain. This keeps one-shot consumers and
all existing vectors intact, without overloading the control ALPN or enabling
`gyblos/http/2`. The seller shares one policy/admission instance across both
free execution ALPNs: the buyer-bound quote/requestId is consumed once across
modes, not once per mode. Ordinary free execution requires both prices and maxAtomic zero.

With the signed `credit` extension the seller reserves the maximum before
generating or sending deltas. It reports usage after generation, including
measured partial usage on disconnect. An unavailable final count leaves the
reservation open if the seller cannot recount locally. A failed report after
deltas does not invalidate a successful inference. The buyer must not replay
the request on the complete ALPN or switch to a wallet payment on failure.

Each response event is canonical UTF-8 JSON prefixed with a four-byte big-endian
length. Events carry version 4, requestId, requestDigest and a zero-based,
strictly consecutive sequence. `delta` adds text; `terminal` carries the existing
complete FreeExecutionResponse. Successful terminal text must equal the exact
concatenated deltas, and terminal usage/context bounds are checked as for the
complete response. An error terminal is unsuccessful, including after partial
text. A `FREE_EXECUTION_SELLER_CANNOT_CONTINUE` terminal carries `delivered`
if and only if at least one delta preceded it; every other error terminal,
for example `LIMIT` after partial text, never carries `delivered`. Its
`outputTokens` may not exceed the UTF-8 bytes of the delivered deltas, since
every token covers at least one byte. `vectors/free-stream-v4.json` pins two
deltas followed by such a terminal with reason `engine_interrupted`. EOF before
terminal, bytes after terminal, unknown fields, invalid UTF-8, noncanonical or
duplicate JSON fields, changed bindings and reordered events are rejected. Fragments are provisional until a valid terminal and EOF.

A delta contains at most 8192 UTF-8 bytes; splitting preserves Unicode scalar
values. There are at most 32768 events including terminal, at most
FREE_EXECUTION.responseBytes+1024 canonical body bytes per event, and at most
twice FREE_EXECUTION.responseBytes across all framed events. The original
256 KiB output-text cap also applies across deltas. JSON escaping counts toward
wire limits; legal text can exceed a wire bound after escaping and must fail
with LIMIT, never be silently truncated. The consumer validates declared frame
length before allocating/reading its body. Per-frame ingress/egress and whole
request deadlines, relay/peer authentication, endpoint quotas and free caps
remain enforced. Writes and consumer callbacks are awaited for backpressure.

Cancellation closes the connection and reaches the engine's abort signal;
late deltas are forbidden. A writer ignoring abort retains its admission permit
until it actually settles. The buyer marks possible transmission before its
first write, so partial/failed writes and any later failure prohibit failover.
Expiry has no grace: quote expiry is rechecked immediately before the first
write. Streaming does not authorize payments, call a
facilitator, modify the v1 flow or reserve capacity during quotation.

## Usage receipts v1

Seller and buyer startup exchange private usage receipts after supported free
execution and completed paid block sessions. Free-only collector ingestion
remains separate; paid collector ingestion and public aggregation are not
enabled. Receipts apply to v2-and-later quotes.
A receipt is evidence of what its signer reports, not proof of model execution,
correctness or independently measured usage.

`ReceiptV1 = { seller: { record, signature }, buyer?: { record, signature } }`.
The seller signs `SellerReceiptV1` with its node key; the optional buyer signs a
separate `BuyerReceiptV1` with its own node key. A seller-only receipt is
unconfirmed. Each signature is 64 Ed25519 bytes encoded as 128 lowercase hex
characters. Optional `buyer` is omitted, never `undefined`.

Signing bytes are UTF-8 of the domain followed by the existing canonical JSON:
`gyblos/receipt-seller/v1\n` and `gyblos/receipt-buyer/v1\n` respectively.
`sellerReceiptDigest` is SHA-256 of the seller signing bytes, lowercase hex.
`signSellerReceipt` and `signBuyerReceipt` parse, sign, then self-verify against
`sellerNodeId` and `buyerNodeId`. `verifyReceipt` strictly parses the envelope,
verifies both available signatures and checks the buyer's seller digest,
requestId and both NodeIds against the seller record. It takes no `now`:
receipts have no expiry. Resolving a node's owner is separate policy.

The seller record has exactly these fields:

- `version: 1`, `requestId` (16-byte lowercase hex), `requestDigest` (32-byte
  lowercase hex), `sellerNodeId` and `buyerNodeId` (32-byte lowercase hex),
  `owner` (32-byte base58 address).
- `selection: { modelId, variant, quantization }`, using the control selection
  grammar; exact `reasoning`, `engineKind`, `metering` and boolean `streaming`.
- `pricing: { kind: 'free' }` or `{ kind: 'paid', prices, network, asset }`.
  Prices use `inputAtomicPerMtok` and `outputAtomicPerMtok`. A negotiated
  channel receipt can also carry `cachedInputAtomicPerMtok`. Amounts and prices
  use the existing canonical decimal/u64 bounds. `amountAtomic`, `feeAtomic`.
- `usage: { inputTokens, outputTokens, reasoningTokens }`, where reasoning
  tokens are nullable to mean unmeasured; the other counts are nonnegative safe
  integers. A free or paid-channel receipt under `cache_usage_v1` can add
  `usage.cachedInputTokens` subject to the measured subset rule above.
  `sizes: { inputBytes, outputBytes, inputChars, outputChars }` uses
  nonnegative safe integers; chars count Unicode code points.
- `timing: { receivedAt, firstTokenMs, totalMs }`: nonnegative safe integers,
  with `receivedAt` in epoch milliseconds and nullable `firstTokenMs`.
- `outcome` (`completed`, `failed`, `cancelled`), `code` (free execution code or
  null), `reason` (stop reason or null), `finishReason` (engine done reason or
  null).

Completed records require null code/reason and a non-null finish reason.
Failed records require a code. Cancelled records require the cancellation code.
A non-null reason is required if and only if the code is
`FREE_EXECUTION_SELLER_CANNOT_CONTINUE`; its value must belong to the public
`FREE_EXECUTION_STOP_REASONS` catalog. Seller upstream credential state is not
public: authentication failures use the generic `engine_unavailable` reason,
never `engine_auth`. The seller-only failed/quota-exhausted golden case covers
an unconfirmed receipt; it requires no buyer signature.

`firstTokenMs <= totalMs`, and `firstTokenMs === null` iff `outputBytes === 0`.
Free pricing requires both amounts to be `'0'`; paid pricing requires
`feeAtomic <= amountAtomic`. Seller canonical records are capped at 2048 UTF-8
bytes, buyer records at 1024 bytes. All records and nested objects reject extra
fields, missing fields, accessors, invalid decimals and `undefined` values.

The buyer record has exactly `version`, `requestId`, `sellerReceiptDigest`,
`sellerNodeId`, `buyerNodeId`, `observed`, `verdict`, and `disputed`.
`observed = { inputTokens, outputTokens, outputBytes, firstTokenMs, totalMs }`:
observed token counts are nullable when the buyer has no tokenizer; bytes and
timing use the seller's integer and first-token invariants. `verdict` is
`agreed` iff `disputed` is empty; otherwise it is `disputed`. Dispute fields
are unique and ordered `inputTokens`, `outputTokens`, `outputBytes`. Timing
is not disputed: each side signs its own network-dependent measurement.

No prompt, response, IP, key or arbitrary provider message belongs in these
records. Full receipts go only to Gyblos; individual raw receipts are not
public. Public data consists of seller/model aggregates, buyer totals and
signed daily snapshots, per the founder's receipt-privacy decision. Collection,
consent, retention and public aggregation are outside this contract.

### Paid block-session usage attestations

For a completed request on `gyblos/session/6`, the existing paid receipt shape
attests independently recounted usage and the amount authorized by the buyer's
terminal cumulative voucher. It is not proof of an on-chain payment, settlement
or refund. The execution digest is `sessionBlockRequestDigest` of the exact
execution request, including its signed quote and channel binding. Receipts
remain separate from payment vouchers and never authorize another generation.

`amountAtomic` is the per-request gross charge, not the deposit or the cumulative
channel total. Given the cumulative total before the request `B`, the accepted
terminal total `C`, and the frozen channel fee split, let `F(x)` be the program's
integer-rounded Gyblos share at total `x`. The attributed `feeAtomic` is
`F(C) - F(B)`. This telescopes across requests; independently rounding each
request's fee would not. The program treasury residual is not a Gyblos fee.
This attribution describes the current split's authorized allocation, not an
exact percentage collected or a transfer already confirmed in the chain.
The sum equals the channel allocation only when receipts cover every authorized
interval; missing receipts or partially authorized interrupted requests leave
gaps and must not be reported as a fully receipted channel settlement.

The buyer requires exact identity, selection, reasoning, execution digest,
pricing, network, asset, charge and fee bindings and non-null independently
recounted token counts. Known usage or byte mismatches prevent countersigning.
Timing remains each node's own observation. `streaming` describes the block
transport even if the local HTTP caller requested one complete JSON response.

Only a verified terminal result and accepted terminal voucher produce a completed
paid receipt. A cut, cancellation or lost terminal ACK does not fabricate one
from partial data. Recovering a saved voucher does not repeat the prompt or
reconstruct receipt observations absent from the journal. Receipt exchange and
private storage are bounded best-effort metadata work: a failure cannot change
the answer, release financial uncertainty or trigger inference again. Existing
free-only collection policy is unchanged; paid aggregate ingestion is separate.

### Telemetry port

`TelemetrySink.emit` is synchronous and must never throw. `flush` drains
accepted work; `close` returns `{ emitted, dropped, failed }`. Both are
idempotent. Events are `request_received`, `first_token`, `completed`, `failed`,
`charged`, `receipt`, `refused` and `unserved`. They have common `at`, `role`,
`requestId`, `buyerNodeId`, `sellerNodeId`, `selection`, `engineKind`, `streaming`.
Only unserved has a null requestId; unserved and refused without a seller can
have null sellerNodeId/engineKind; those two fields are absent together. A refusal carries one static reason:
`seller_busy`, `daily_cap`, `buyer_cap`, `quote_rejected`, `connect_failed`,
`engine_not_ready`. There are no free-text fields.

`toTelemetryRecord` creates a detached, recursively allowlisted record,
including nested receipt fields. Invalid closed values fail locally; sinks
count projection failures as drops. `fanOut` isolates each destination's
exception, sums sink emitted/dropped counts plus its own caught emit failures,
and combines failure flags. It has no clock, I/O or plugin dependency.

The private file plugin is lazy and opens only on first emit, under the role's
`telemetry` directory, using the existing `diagnostic-*.jsonl` private runtime
log. Its open buffer is bounded by `PRIVATE_LOG_LIMITS.pendingRecords`.
Serialized records including newline are capped at 4096 bytes. Accepted events
increment emitted; buffer/projection drops and runtime log drops increment
dropped; persistence failure sets failed. The console plugin uses only its
injected write and emits one JSON line per projected event. The node installs
the file plugin only when file telemetry is enabled at startup, next to its
always-on metrics uploader observer; it never composes the console plugin.

## Receipt exchange channel v1

`gyblos/receipt/1` exchanges signed usage attestations independently
of control, free inference and the reserved paid HTTP v2 path. It never carries
inference input, starts generation, reserves capacity or authorizes payment.
Seller and buyer startup explicitly enable this independent metadata channel;
receipt failure never authorizes inference or changes its payment state.

Each bidirectional stream carries one request and one response, each as a
four-byte big-endian body length followed by canonical UTF-8 JSON and sending
EOF. Both bodies are capped at 8192 bytes, with the existing canonical depth
limit of 16. Reject excessive lengths before allocating/reading the body,
invalid UTF-8, duplicate fields, extra bytes/messages and incomplete EOF. The
existing receipt record caps and signatures remain unchanged. New independent
channel byte vectors are in `vectors/receipt-channel-v1.json`; old vectors and
signing domains are unchanged.

Request: `{ version: 1, requestId, method, params }`. The RPC requestId is a
16-byte lowercase-hex correlation ID chosen by the caller; it is distinct from
the execution requestId embedded in receipts. Methods:

- `receipt.get` takes `{ executionRequestId, requestDigest }` with one optional
  field, `acceptVersion: 3`, for a buyer with a split approval history. No
  other value is legal. The seller returns a seller-only or previously
  confirmed receipt from its existing store, scoped to its own NodeId and the
  authenticated buyer NodeId. A v3 result requires the explicit field. Without
  it, a seller holding a split receipt returns `RECEIPT_VERSION`. A capable
  buyer rejects an unsolicited v3 response. Ordinary v1 and v2 lookups stay
  byte-for-byte unchanged.
- `receipt.confirm`: params are exactly `{ receipt }`, requiring both signed
  records. The server verifies both signatures and their cross-binding, checks
  its local seller identity and authenticated buyer, and compares the seller
  digest with its existing record. It cannot create an unissued seller receipt.
  Identical confirmation is idempotent; a different buyer attestation for the
  same record is a conflict. A store must atomically compare and set so races
  cannot overwrite the first accepted buyer observation.

Response: `{ version: 1, requestId, result: { receipt } }` or exactly one
`error: { code }`. The validated RPC ID is echoed. Static codes are
`RECEIPT_INVALID`, `RECEIPT_VERSION`, `RECEIPT_BINDING`, `RECEIPT_SIGNATURE`,
`RECEIPT_NOT_FOUND`, `RECEIPT_CONFLICT`, `RECEIPT_BUSY`, `RECEIPT_LIMIT`,
`RECEIPT_CANCELLED`, `RECEIPT_INTERNAL`. Malformed framing/requests and admission
failures close the stream without reflecting an unvalidated identifier. Errors
from storage/native callbacks never expose their messages. Missing and foreign
buyer records are indistinguishable on lookup. Receipts do not expire here.

The client checks the Iroh peer, configured relay policy, RPC ID, execution
requestId/digest and both receipt NodeIds, and verifies all returned signatures.
A confirmation acknowledgment must contain the exact submitted pair. Remote
static errors are marked remote separately from local failures. Owner trust and
full selection/measurement policy remain the caller's independent responsibility;
use the core receipt builders before countersigning, never received claims as
expected context. A signature is an attestation, not proof of execution or usage.

Endpoint connection-open rates, global/source/peer admission and request quotas
apply first. Receipt streams use a separate receipt connection family with the existing
per-peer family cap; endpoint global/source/open-rate budgets remain shared.
Close the inference connection before opening receipts. A stalled receipt
connection cannot consume the inference family cap.
One independent receipt `ControlAdmission` instance per server then applies the
existing `CONTROL_CAPACITY` limits (32 connections/queries, 4 per peer, global
100/s burst100, peer5/s burst10, 1024 peers and existing idle eviction semantics).
These are provisional shared policy values, not measured capacity. The absolute
query deadline, including EOF, storage, crypto and response, is at most 10 s;
connection idle/lifetime and receive/stream windows retain endpoint limits.
Invalid requests consume quota; no queue is introduced. Client operations on one
transport are serial; its receipt connection may be reused only for receipt RPCs.
Cancellation closes its connection and rejects late results. Uncancellable native
connects remain tracked/busy until settled and are closed if they resolve late.
The caller owns the endpoint; close never shuts down other ALPNs.

An injected store owns retention, bounded capacity, persistence and atomicity.
It must honor the abort signal before committing. A confirmation already
committed when cancellation occurs may have lost its acknowledgment; querying
or resubmitting that identical pair is safe and never reruns inference. This
adapter neither retries automatically nor claims durable/collector acceptance.
The transport takes an injected store; node composition owns signing. Free node startup supplies
the private local store described below. Full receipts stay private; no
collector, publication or aggregate export is enabled.

### Free inference receipt composition

After admitted free inference, the seller signs actual observations and stores
a seller-only record. Completed responses use validated usage; failed or
cancelled executions may record known recounted usage and partial output sizes.
Unknown provider usage is never replaced by an admission estimate. Pre-engine
refusals produce no receipt. A seller completion attests its result, not delivery
to the buyer. Buyer signatures are produced only for verified successful
responses, binding their independently held execution context. Independent token
counts remain null until a buyer-side counter exists. UTF-8 sizes and timings
are observations; signatures do not prove their truth.

Each role has a content-free private snapshot under its configured home. At
most 256 records and 1 MiB are retained; oldest entries are evicted to satisfy
both limits. Records expire logically seven days after first local storage;
reads ignore expired entries and the next successful write removes them. No
background purge is claimed. Files are 0600, directories 0700, with bounded
reads, strict signed parsing, exclusive updates and staged atomic replacement.
Unsafe/corrupt state fails closed for receipts without resetting or repairing
files. A crash can leave an exclusive lock; the runtime does not reclaim it.

Receipt work is scheduled in the background, outside inference response/done
deadlines, with one active operation per process/role and no queue. Seller signing/storage has a 500 ms budget; buyer lookup, countersigning,
local persistence and confirmation together have 2 s. Uncancellable work remains
tracked until settled; later receipt work is dropped meanwhile. Cancellation
checks precede commits and late results are ignored. Shutdown aborts receipt
work without waiting indefinitely. A seller that receives `receipt.get` for a
receipt it is still signing or storing answers once that work finishes, within
the same 500 ms budget, instead of with not-found; a receipt it is not storing
is not-found at once. The buyer may make three metadata attempts on static
not-found/busy/internal replies with a 40 ms delay, within its budget.
It persists its first signed pair before confirming and reuses that exact pair
after a lost acknowledgment. Conflicting buyer attestations never overwrite it.
A failed or missing receipt never retries inference, changes the selected seller
after prompt transmission, discards successful output or enables a payment.

## Reusable buyer-authorized payment session port

`payment-session` is an additive library contract over the existing pinned
Solana x402 `batch-settlement` wire, not a replacement for existing paid execution.
The financial port itself defines no ALPN; the opt-in transport is specified below. Session terms bind both wallet/NodeId pairs,
network, asset, receiver, fee payer, receiver authorizer, fee policy, bounded
deposit, host expiry and withdrawal grace. The opening memo is
`gyblos/payment-session/v1:` followed by SHA-256 of
`gyblos/payment-session/v1\n` and the canonical JSON of all session terms.

An opening has a zero-charge buyer voucher. Each request reserves its ceiling
under a unique 128-bit lowercase-hex request ID and a 256-bit digest already
verified by its host. A bill binds those fields, its actual charge and the new
cumulative total. Only independently verified usage is eligible for buyer
approval. The native SDK voucher signs channel ID, cumulative amount and expiry,
not Gyblos request metadata. Its expiry is the SDK zero sentinel; request and
quote correlation must therefore be enforced in both local journals and the
authenticated host protocol, never inferred from the native voucher alone.

Finalization freezes the highest accepted voucher and stops new admissions.
The seller can present it without the buyer remaining online. The SDK's
receiver close authorization is distinct from buyer spending authority.
Retries retain the same buyer voucher and financial amount. A local deadline
or disconnected HTTP stream does not itself execute settlement or a refund.
No existing offer, free/paid execution or golden vector is modified by this port.
[Session composition and limitations](../../docs/payment-sessions.md).

### Merchant batch v1

The optional HTTPS merchant adapter binds concurrent purchases to one session
request. Both digests below are SHA-256, encoded as lowercase hex. All inputs
are UTF-8 and each `\n` denotes a single LF byte.

- For each line, concatenate `gyblos/merchant-line/v1\n`, the canonical JSON of
  the complete validated offer, one LF and the output of
  `JSON.stringify({ requestId, seller, prices, chat, maxAtomic })` in that
  property order. Preserve the nested order and ECMAScript number formatting of
  the validated purchase, including fractional sampling parameters in `chat`.
- For the batch, concatenate `gyblos/merchant-batch/v1\n` and the canonical JSON
  of `{ channelId, baseAtomic, lines }`. Each line binds its UUIDv4 `requestId`,
  line `requestDigest` and `maxAtomic`. Reject duplicate IDs and sort lines by
  ascending request ID before encoding. The session request takes the first
  32 hex characters of the batch digest as its ID, the full digest as its
  request digest and the sum of the line ceilings as its maximum.

The [merchant vector](vectors/merchant-batch-v1.json) covers both encodings.
The cumulative voucher and the settlement wire stay unchanged.

Exact fee collection is not part of this active port.
[ADR 0009](../../docs/adr/0009-exact-protocol-fee.md) proposes migration
semantics; implementing them requires approval plus a new explicitly versioned
payment session, vectors and journal migration. Existing signed terms, vouchers,
receipts and channel distributions must never be reinterpreted under that
future rule.

## Reusable session v3 streaming (retired)

Retired: the active reusable-session channels are `gyblos/session/4` and
`gyblos/session/6` (see the [version matrix](#version-matrix)). This section
explains the frozen v3 vector bytes. At the time, the active reusable-session
channel was `gyblos/session/3`, envelope version 3,
with `gyblos/session-request/v3\n` for the canonical inner execution and
`gyblos/session-rpc/v3\n` for the outer RPC. Both peers upgrade together;
preparation fails before a new deposit opening on a v1/v2-only peer. Only one
active session implementation is kept. All previous v1/v2 vectors are frozen;
SDK cumulative voucher, terms and journal schemas are unchanged. Saved original
approvals recover over v3 with their exact original digest/bill/voucher, never a
reconstructed execution request. The historical v2 specification below remains
an explanation of those frozen bytes, not another active runtime.

PREPARE, OPEN, APPROVE, SNAPSHOT and CLOSE remain one bounded canonical JSON
frame and EOF. EXECUTE returns zero or more delta frames followed by exactly
one terminal frame and EOF. Every event contains version 3, the outer requestId,
the SHA-256 outer requestDigest, a zero-based contiguous sequence and type.
A delta has type `delta` and nonempty text; a terminal has type `terminal` and
response containing the existing complete BatchChannelResponse, including the
inner execution-bound bill or a static typed error. The outer request identifier
is independent of the quote's inner execution identifier. Unknown/duplicate
fields, noncanonical JSON, invalid UTF-8, reordered/crossed/replayed events,
missing terminal and any byte after terminal are refused.

Each delta is at most 8192 UTF-8 bytes, the stream has at most 4096 events
including the terminal, and total encoded frames including prefixes stay within
1048576 bytes, the former response budget. Prefixes exceeding the remaining
aggregate budget are rejected before body allocation. Output content remains
bounded by 262144 bytes, input 65536 bytes, 1024 messages and 128 output tokens;
context, signed price/budget, admission and absolute request deadlines are
unchanged. Deltas reserve 2048 bytes for a static error terminal. JSON escaping
and the repeated complete terminal text can exhaust the encoded budget earlier
than content size; return static LIMIT instead of a success that cannot fit.
Generation waits between events use the existing absolute request deadline.
After the first byte, incomplete prefixes and bodies retain the ingress deadline.
Consumers and writes are awaited with existing per-stage deadlines; cancellation
seals publication even if the engine ignores abort. Quote freshness is checked
before admission, not required to remain live during generation.

The engine receives intact conversation history. Seller output is bounded and
recounted over the accumulated text prefix, never by summing separate fragment
token counts. The final engine text must exactly match emitted text. The buyer
independently recounts full rendered input and concatenated output, checks the
terminal/bill, and requires EOF before cumulative signing. Visible fragments are
provisional until that verification; an error is not a successful answer.
Cancellation or loss before a verified terminal creates no new approval and
leaves recovery/closure pending; the seller can collect its previous highest
accepted signature only, with one unsigned last response as bounded exposure.
Once verified usage has entered durable approval, an abort cannot revoke an
already-started signature: recover its exact original financial approval without
replaying the prompt. No detached post-cancellation approval is introduced.

Independent Node/OpenSSL fixtures are batch-channel-v3.json,
batch-prepare-v3.json, batch-startup-v3.json and batch-stream-v3.json. Existing
free-stream contract remained unchanged; per-request paid-stream/1 is retired
since.

### Session admission and inference quota

Endpoint connection-open rates, pending/source/global/per-peer connection caps,
route policy and shared concurrency apply first, with their existing values.
A session connection stays in the data connection family, but does not reserve
an inference grant merely by connecting. It remains admissible after the peer
or global inference quota is exhausted, subject to all those transport caps.

Every session stream, including malformed/incomplete input and EXECUTE, also
consumes an independent session query-rate budget using the existing
CONTROL_CAPACITY policy: 5/s with burst 10 per NodeId, 100/s with burst 100
globally, and a bounded 1024-entry peer table with 60-second idle expiry. This
budget is shared by all session connections; it is separate from the control
and receipt budgets. It guards ingress attempts, not an additional execution
slot or a shorter generation deadline. A refused ingress attempt closes the
connection before service dispatch. Streams retain the endpoint concurrency
slot through parsing, service completion, egress and draining cancellation.

Only a complete, canonical, validated EXECUTE consumes the existing per-peer
and global inference window quota, immediately before dispatch and exactly
once, even if the service refuses it. An exhausted quota returns a correlated
static LIMIT terminal without dispatching the prompt. PREPARE, OPEN, APPROVE,
SNAPSHOT and CLOSE consume no inference quota. Consequently the last accepted
execution can still approve its verified usage, recover its original approval
after a lost ACK/reconnection, and request closure. Query-rate exhaustion or
full transport capacity can still refuse those operations; this is no bypass
of abuse controls and grants no priority over active work. Reconnection never
erases spent inference quota, changes a financial intent or retries a prompt.

## Reusable conversation session channel v2 (retired)

Retired; see the [version matrix](#version-matrix). `gyblos/session/2` replaced the active session v1 transport. Both peers must
upgrade; the buyer requires successful v2 preparation before calling its opening
or signing port. It never falls back to session v1 or to per-request payment.
The previous v1 contract below is frozen historical context, not a second
registered implementation. `gyblos/paid-stream/1` is retired too; see the
[version matrix](#version-matrix).

The v2 envelope uses `version: 2` and the same six RPC methods, frame bounds,
strict parsing, authenticated peers and pinned financial terms described below.
RPC correlation uses `gyblos/session-rpc/v2\n`; execution binding uses
`gyblos/session-request/v2\n` over the complete canonical inner request,
including every historical role/content and the signed quote. No fields are
removed before hashing. v1 envelopes and replies fail closed, and their digests
cannot authorize a v2 execution.

The input is a nonempty text conversation: an optional nonempty system message
first, then alternating user/assistant turns beginning and ending with a user.
Unknown fields, tools, non-text modalities and other reasoning are refused.
Session bounds are fixed independently of free execution: at most 1024 messages,
64 KiB total content bytes, and 128 output tokens, additionally constrained by
the quote, model context, caller policy and request budget. Existing 1 MiB RPC
frames and depth 16 remain unchanged; JSON escaping counts toward the frame.

Both parties recount the entire rendered conversation with the selected model's
public `ChatTokenizer.chat` implementation, including the system and historical
assistant messages. The seller passes the same messages intact to the engine.
There is no concatenation, last-turn shortcut, declared-usage fallback or silent
history trimming. Unsupported templates/control tokens, unsafe counts, context
and worst-case budget violations fail before financial construction on the
buyer and before reservation/generation on the seller. The buyer recounts the
received output and verifies full input usage before cumulative signing.

SDK vouchers, financial session terms and the private journal remain v1 and
unchanged. A saved v1 approval may be acknowledged over v2 with its original
request ID, digest, bill and voucher; recovery never recalculates that digest or
reconstructs a prompt. Replay high-water state remains. New executions use v2
binding. No conversation content is persisted or logged. Possible-send marking,
uncertainty, cancellation, autonomous finalization and one-active-per-seller
admission retain their existing behavior. Execution is still one complete
response; token streaming over reusable sessions is separate work.

Independent Node/OpenSSL vectors are `batch-channel-v2.json`,
`batch-prepare-v2.json` and `batch-startup-v2.json`. All v1 fixtures remain
byte-identical and are tested independently along with explicit v1 rejection.

## Reusable single-seller session channel v1 (retired)

Retired; see the [version matrix](#version-matrix). `gyblos/session/1` was a separate, opt-in Iroh ALPN. It is registered only by a host
that supplies a matching session service. The control, free, receipt and
reserved HTTP ALPNs, signed quote formats and vectors of that time were
unchanged; paid-stream/1 is retired since.
A quote's existing protocol field does not advertise this optional channel.
The host independently pins both identities and financial session terms; the
index and remote peer never choose those policies.

Each RPC uses one bidirectional stream: four-byte big-endian length, canonical
UTF-8 JSON and sender EOF, followed by one similarly framed reply and EOF.
Requests and replies are each at most 1 MiB excluding the prefix; an opaque SDK
opening is at most 512 KiB at the RPC boundary. The pinned financial adapter
additionally restricts its known-field SDK opening to 8 KiB and its transaction
to the SDK Solana packet bound before persistence, with initial proof verification.
The existing depth limit of 16 applies. Oversized
lengths are rejected before body allocation; invalid UTF-8, duplicate fields,
noncanonical JSON, trailing data, multiple messages and unknown fields fail.
Response JSON escaping counts against the frame bound: a legal text whose
encoded reply would be too large produces a correlated static LIMIT reply,
not a partial result. Invalid unparsed requests close without a reply.

The envelope is `{version: 1, requestId, method, params}`. RPC request IDs are
128-bit lowercase hex. The reply includes `version`, the same `requestId`,
`requestDigest` and exactly one `result` or static `error.code`.
`requestDigest` is SHA-256 of `gyblos/session-rpc/v1\n` plus the entire parsed
canonical request. Existing session and paid-execution error catalogs are used;
provider messages, input, private SDK payloads and network addresses are never
reflected. Remote errors are marked separately by the local client API.

| Method     | Params                                                                             | Result                                     |
| ---------- | ---------------------------------------------------------------------------------- | ------------------------------------------ |
| `prepare`  | fresh signed `quote`, optional full proposed `terms`                               | full provisioned `terms`, no side effects  |
| `open`     | `payload` (opaque SDK opening string), fresh signed `quote`, optional same `terms` | `snapshot`                                 |
| `execute`  | `channelId`, quote-bound `requestId`, fresh signed `quote`, `input`                | complete `value` and `bill`                |
| `approve`  | `bill`, buyer-signed cumulative `voucher`                                          | exact acknowledged `snapshot`              |
| `snapshot` | `channelId`                                                                        | `snapshot` metadata                        |
| `close`    | `channelId`                                                                        | independently verified seller `settlement` |

`prepare` is an additive capability and terms-agreement operation on this ALPN;
all earlier methods, digests and vector bytes remain unchanged. A seller that
does not implement it rejects the method. The current shared buyer requires a
successful correlated preparation reply before calling its opening/signing
port; an older seller therefore fails before any new opening signature. An
earlier provisioned buyer can still use the unchanged `open` contract.

Preparation accepts the quote and optionally the full proposed terms: no prompt
or SDK opening. A provisioned host may omit terms exactly as before. An
unassigned startup host requires the proposal, checks its locally allowed buyer
and financial policy, and allocates no resource until OPEN presents a valid SDK
proof whose memo binds those identical terms. OPEN repeats the proposal so a
prior stateless preparation is never a reservation. Unknown fields are rejected.
After authenticating the buyer and checking the fresh signed priced
quote, exact warmed model and live readiness, the seller returns the exactly matching terms. It calls no financial-session or engine methods and creates
no journal, reservation, channel or background worker. This reply is metadata,
not an offer signature, independent identity proof or finalized-chain proof.

The result is exactly `{terms}`. Terms have exactly `buyer`, `buyerNodeId`,
`owner`, `sellerNodeId`, `network`, `mint`, `payTo`, `feePayer`, `authorizer`,
`treasury`, `protocolFeeBps`, `depositAtomic`, `expiresAt` and
`withdrawDelaySeconds`. Addresses and NodeIds use the existing strict control
primitives; deposit is a positive canonical bounded decimal, host expiry and
withdrawal delay are positive safe integers, and basis points are an integer
within the existing denominator. Adapter-specific network, grace and party
policy remains enforced by the financial constructor.

The buyer strictly parses both remote terms and its independently authorized,
persisted local terms and requires exact canonical equality of every field.
Remote terms never raise the deposit, extend expiry/grace or alter parties or
fees. The existing request ID and whole-request digest bind the reply to the
specific preparation quote. Identity, quote policy, zero-skew time and
cancellation are rechecked after preparation and before the opening port. A
failed preparation does not discard or replace any earlier uncertain opening
or financial approval. Hosts must still restore the original terms and attempt
before new execution; arbitrary-peer provisioning and implicit application
activation are not authorized by preparation alone. The independent
`batch-prepare-v1.json` and `batch-startup-v1.json` vectors supplement the unchanged
earlier fixtures. The latter pins the optional-terms PREPARE and OPEN encodings.

The inner execution request signs no new payment authorization. Its session
request digest is SHA-256 of `gyblos/session-request/v1\n` plus the canonical
`{channelId, requestId, quote, input}`. The persisted financial reservation/bill
binds that digest, quote request ID and quote budget. The full prompt is never
written into the session journal. The SDK cumulative voucher retains its native
signing format; the journals and authenticated channel enforce request binding.
Inference IDs/digests are single-use; the same accepted financial approval may
be acknowledged again without new inference or charge.

Before any engine call the seller checks its authenticated buyer NodeId, its own
quote signature and zero-skew validity, all pinned financial identities/terms,
exact warmed selection/model/capabilities, implemented reasoning, supported
input, live nonbusy readiness, context/output limits and affordable budget. This
version supports one user message, reasoning `off` and a complete response.
Input/output prices must not both be zero and the quote budget must be positive;
free quotes keep the existing transaction-free path. The session reserves the
request ceiling before generation and forbids another active request.

Before signing, the buyer independently verifies seller identity and selected
catalog/quote policy, validates response correlation and bounds, recounts
received input/output, and recomputes the charge at the signed per-million
prices. It signs only that verified amount. An approval ACK must match the
channel, exact cumulative voucher amount and zero remaining reservation. A
reported settlement is not proof for the buyer: its independent finalized-chain
observer must confirm the actual amounts/transaction before local reconciliation.

Transport connection-open rate, global/per-peer connection and request budgets
apply first; the host's one-active-session operation budget applies separately.
Existing ingress/egress deadlines and absolute inference deadline apply. Cancel
closes the connection, suppresses late publication and drains native operations
before releasing admission. The client marks possible transmission before its
first write, never retries inference and closes late-arriving connections.
Quote time is rechecked immediately before sending. Financial approval recovery
is explicit and reuses the original approved bill; it never sends a prompt.

The seller's financial worker persists independently of the Iroh connection and
can finalize the highest accepted voucher while the buyer is offline. Both sides
offline still means no submission. This channel changes no fee, journal format,
mainnet restriction or restored-state guarantee. Arbitrary-peer provisioning,
concurrent requests, multiple sellers, implicit activation, a public gateway and
streaming on this new ALPN remain separately scoped. The normal seller daemon
and buyer chat can explicitly enable one pinned pair as described in the
[session startup policy](../../docs/payment-sessions.md#explicit-startup-policy). New canonical/digest/frame
vectors are in `vectors/batch-channel-v1.json`; older vectors are unchanged.

The local buyer opening port accepts an optional synchronous operation guard.
The SDK adapter invokes it immediately before each new transaction/message
signature, rechecking cancellation and quote/host expiry after delayed hints or
private writes. A signature already in progress may finish internally, but its
result is not transmitted after cancellation. This changes no signing bytes.

## Active common tool-aware execution

The active execution profiles are free `gyblos/free/4` and
`gyblos/free-stream/4`, and reusable paid
`gyblos/session/4` (version 4, domains `gyblos/session-request/v4\n` and
`gyblos/session-rpc/v4\n`). Earlier paid/session descriptions and golden
vectors document retired wire profiles; they are not additional registered
ALPNs. Free vectors, existing offers, cumulative SDK voucher signatures and
financial journals are unchanged. Upgrade both peers together; no downgrade,
reconstructed old request or automatic prompt replay is supported.

`InferenceInput` and `InferenceResult` own the common conversation, tools,
choice, output and usage shapes. `@gyblos/inference` owns capability validation,
generation, output validation and independent usage verification over injected
engine/meter ports. Economic policies remain outside that package: zero-price
quotes use caps and construct no financial service; positive-price tool
execution uses an explicitly authorized reusable session. Selection asks for
tools for definitions or prior tool turns, regardless of price. Only a seller
with an implemented engine and the required execution/meter ports may quote
that capability. Free and paid executions observe the same metadata lifecycle;
local persistence remains opt-in and no external export is enabled implicitly.

A control offer query may carry `longAnswer: true`, and only that value. A buyer
sends it only when it asks a paid seller for more than 4096 output tokens. The
signed offer covers it through `requestDigest`. A seller that does not know the
field refuses the query as invalid, and the buyer may ask again for 4096 tokens
without the field. Requests without it keep their exact bytes.
`vectors/control-v2-long-answer.json` fixes the bytes and digest of a query with
the field.

A control offer query may also carry `longInput: true`, and only that value. A
buyer sends it only when the conversation and tools of a paid request pass
262144 bytes, or their JSON passes 983040 bytes (1 MiB less 64 KiB for the rest
of the request). A seller that does not know the field refuses the query as
invalid, and the buyer goes to another seller. Requests without it keep their
exact bytes. `vectors/control-v2-long-input.json` fixes the bytes and digest of a
query with the field.

An execution request is one frame of at most 2 MiB. Its sender writes it in
pieces of at most 65536 bytes, and the receiver reads it the same way. Pieces
are not framed: the bytes on the stream are those of a single frame. The time to
receive a request grows with what has arrived: 5 seconds for the first piece,
then one more second for every 60000 bytes, and never more than 40 seconds in
all. A seller gives that longer time only to a buyer with an open channel; any
other request has 5 seconds in all.

A free or paid execution may ask the engine for request options. Three optional
fields carry them, and a request that asks for nothing has none of the three and
keeps its exact bytes:

- The offer query may carry `options`: 1 to 16 distinct names of at most 32
  characters that match `[a-z][a-z0-9_]*`. A seller ignores a name it does not
  know. A seller that does not know the field refuses the query as invalid.
- The signed offer may carry `options`: the asked names that this offer serves,
  in the order they were asked. The field is absent when it serves none. A buyer
  refuses an offer that lists a name it did not ask for.
- `input` may carry `options`: a non-empty object whose keys are names in the
  offer. Each value is an integer: `temperature` from 0 to 2000000, `top_p` from
  0 to 1000000, and `presence_penalty` and `frequency_penalty` from -2000000 to
  2000000, all in millionths, and `seed`, a safe integer. An unknown key, or a
  key the offer does not list, is refused by the buyer before it signs and by the
  seller before generation.

A seller whose offer stopped serving a listed option refuses the request with
`PAID_EXECUTION_UNSUPPORTED` or `FREE_EXECUTION_UNSUPPORTED` before generation.
An engine that rejects a request with options ends with the same code, unbilled,
and a paid reservation or signup credit is released. A free admission keeps its
full debit, as after any engine failure. The catalog does not list options. A buyer has
no proof that the engine applied one.
`vectors/request-options-v1.json`, computed independently with Python, fixes the
bytes and digests of a query, an offer, a free request and a paid request with
options. The decision is [ADR 0068](../../docs/adr/0068-signed-request-options.md).

Session v4 accepts tool definitions, choice and tool-result history, and tool
calls on its complete result or stream terminal. The entire input is bounded at
1048576 bytes, 1024 messages and 32768 output tokens; definitions and tool JSON
consume the input bound. A stream carries at most 65536 events, and its encoded
frames stay within 1 MiB for every 4096 output tokens, or part of them, that the
request asks for; one frame never exceeds 1 MiB. A quote for more than 4096
tokens carries `longAnswer: true`, above. Prices are
unchanged; long requests add the admission rules below. Deltas remain text. Calls are held until the terminal,
validated against the offered tools and choice, and included in independent
usage verification before any new cumulative voucher is signed. Incomplete or
invalid terminals authorize no new charge; prior accepted obligations remain
recoverable without sending another prompt.

`parallel_tool_calls` in a request's signed `options` asks for at most one tool
call. Its only value is `false`; a request that does not ask has no such key. A
seller of this release lists the name in every offer whose query asks for it,
whatever its engine, because the seller applies the limit itself: when a second
call starts, it stops the engine and answers with the text and the first call.
Calls that an engine opens together are read until the first one is complete. A
buyer refuses a result with more than one call before it signs for it, and the
seller refuses to send one. A recounted bill counts the text and that call. A
declared bill has no final count from the provider. It is the count the provider
gave when that call ended, or the seller's estimate for the text, the reasoning
of a paid answer and that call, as for a stopped answer. Both stay within the
bounds of any declared bill. The key changes nothing in a request without callable tools. A
seller may also send the limit to its engine, and an engine that rejects it ends
the request as any other option it rejects.
`vectors/request-options-one-tool-v1.json`, computed independently with Python,
fixes the bytes and digests of a query, an offer, a free request and a paid
request that ask for it.

A free or paid execution input asks for a JSON answer with
`options.response_format`: `{type: "json_object"}`, or `{type: "json_schema",
name, schema}` with an optional `description` and an optional `strict`, whose
only value is `true`. `name` follows the rules of a tool name. `schema` is the
JSON text of one object, at most 65536 bytes and 128 nested levels, so signing
never reorders it and any engine can write it. The query and the signed offer
name `json_object` or `json_schema`, and `json_with_tools` too when the same
input offers tools. The name, description and schema consume the input bound and
count as input as one more tool does. A recounted offer adds nothing for the
schema, because the pinned template never holds it. The seller passes the format
to its engine and does not check the answer against it. The answer streams, ends
and is billed as any other, also when `finishReason` is `length`.
`vectors/request-options-json-v1.json` fixes the bytes and digests of a query,
an offer, a free request and a paid request.

Recounted input includes the model's whole conversation template, tool
specifications and tool results. Tool choice `none` uses exactly the template
sent to the engine, excluding the definitions block. Recounted output includes
canonical assistant text, tool names, arguments and template markup, excluding
local call identifiers. A tool-only response can therefore have positive usage
with empty text. This is the agreed public rendering, not a claim that every
remote provider tokenizes internally in that form. A recounted paid request
that offers callable tools requires a tokenizer able to render tool output
before financial construction, and because that output is not a certifiable
text prefix it uses complete-response execution: the buyer recounts the
terminal before signing. A declared paid tool request uses the same
complete-response shape; the buyer validates provider-reported usage against
byte bounds instead of recounting it. Tool choice `none`, or
tool-result history without currently offered definitions, may use block
checkpoints.

Telemetry is observational: failed sinks, clocks and generation callbacks do
not change inference, caps or billing. Both peers record received, first usable
output and one completed/failed/refused terminal. Tool-only first output is
observed with its validated result. A session bill or approved voucher is not a
confirmed payment; it emits no per-inference `CHARGED`. Channel totals are not
attributed to the last request. Existing free signed usage receipts remain
free-specific; this change does not fabricate paid usage receipts.

A request above 65536 input bytes or 128 output tokens is long. Before a
deposit or replacement for one, the buyer sends PREPARE with
`agentLimits: true`. A peer without this extension closes the stream without a
reply. A seller with long requests turned off refuses with
`PAID_EXECUTION_UNSUPPORTED`, and one pausing that buyer after unpaid long or
callable-tool cuts with `PAYMENT_SESSION_LIMIT`. When the offer's tokenizer
certifies prefixes, a long EXECUTE over the whole-response protocol is refused
with `PAID_EXECUTION_UNSUPPORTED` unless the input offers callable tools; any
other long input must use block checkpoints (v6). PREPARE does not carry the
input, so a long PREPARE over the whole-response protocol is admitted and this
distinction is enforced at EXECUTE.

Every request has one absolute deadline: 180 seconds within the former bounds,
otherwise 180 seconds plus 10 ms per estimated input token (4 bytes each) plus
100 ms per output token above 128, at most 20 minutes. During a long request
the seller may send content-free `progress` stream events, or `progress` blocks
on the block exchange, at most one every 10 seconds. They renew idle deadlines
and authorize no charge. The buyer refuses progress on a request within the
former bounds, and after 128 progress frames. The ALPN, envelope version,
digest domains, vectors and financial signatures are unchanged.

New independent Node/OpenSSL vectors are
`batch-channel-v4.json`, `batch-prepare-v4.json`, `batch-startup-v4.json`,
`batch-stream-v4.json` and `batch-tools-v4.json`. All historical vectors stay
byte-identical and their retired versions are rejected by active parsers.

## Reasoning output on session/4

A session/4 quote carries its signed reasoning level: `off`, `low`, `medium` or
`high`. Only a quote whose level is not `off` may deliver model reasoning. The
ALPN, envelope version and digest domains are unchanged, and no existing vector
changes; the change is carried by the level already bound in the quote.

- The stream gains a `reasoning` event with `text`. It has the same shape, bound
  and sequence rules as a `delta` event (at most 8 KiB per event, one shared
  sequence). A `reasoning` event on a quote whose level is `off` fails the stream
  with `PAYMENT_SESSION_BINDING`.
- The terminal `value` may carry `reasoning`, a non-empty string. It must equal
  the concatenation of the `reasoning` events, and `text` must equal the
  concatenation of the `delta` events. When no reasoning event was delivered,
  `reasoning` is absent. A mismatch on either channel fails the terminal with
  `PAYMENT_SESSION_BINDING`.
- Reasoning and text share one output bound: their combined UTF-8 bytes are at
  most 256 KiB (`FREE_EXECUTION.outputBytes`). Going over it on the stream fails
  with `PAYMENT_SESSION_LIMIT`; a terminal over it fails as an invalid response,
  as an oversized text terminal does today.
- A terminal for an `off` quote must not carry `reasoning`; the parser refuses
  an unknown key as an invalid response.
- The free execution result (`gyblos/free/4`) and the session/6 checkpoint
  terminal never carry reasoning.
- A quote whose level is not `off` is served only with declared metering. A
  recounted quote with a level other than `off` is refused with
  `PAID_EXECUTION_UNSUPPORTED` before any reservation, whether or not it uses
  blocks.
- Billing is not part of the wire contract. A declared bill counts the streamed
  reasoning in the delivered bytes it is checked against, the same as the text,
  and the seller keeps a provider's reported reasoning token count, only when it
  is a safe integer no larger than the completion tokens, for its receipt. The
  wire carries input and output tokens only (ADR 0028).

New independent vectors are `batch-stream-reasoning-v4.json`: a `high` quote
with a `progress` event, one `reasoning` event, two `delta` events and a
terminal carrying the reasoning. Its request digest is checked by Node and
WebCrypto in `tests/batch-stream-reasoning-vectors.test.ts`.

## Reusable session block checkpoints (v6)

`@gyblos/protocol/session-blocks` defines the checkpoint grammar for
`gyblos/session/6`. It replaces `gyblos/session/5`, which delivered the final
block before its approval; the two versions do not interoperate. This contract alone does not register or advertise the ALPN.
The existing session-v4 contracts and vectors remain unchanged. The native
payment program, cumulative voucher bytes and final settlement are unchanged.
There is no payment transaction per response block. A final settlement phase
can require more than one native transaction.

A checkpoint carries the channel, original inference `requestId` and
`requestDigest`, zero-based block index, newly delivered text, cumulative request
usage, cumulative request charge, cumulative channel charge, either a full
terminal result or `null`, and a `salt`. The terminal text must equal all
delivered text, and its usage must equal checkpoint usage. A terminal checkpoint
carries 32 random bytes from the seller as lowercase hex in `salt`; every other
checkpoint carries `salt: null`. The salt keeps the sealed digest from revealing
a short or guessable final block. The final result uses the existing
inference/tool grammar; tools remain complete values, not partially accepted
arguments. The request digest is SHA-256 of the validated existing inference
parameters under `gyblos/session-request/v6\n`. A checkpoint digest is SHA-256 of
its strict canonical JSON under `gyblos/session-block/v6\n`. Domain suffixes are
literal LF bytes. Neither digest is a new native payment-signature format.

The exchange is strictly alternating on **one bidirectional execution stream**:
checkpoint → approval containing its digest and native cumulative voucher →
durable seller ACK containing that digest and cumulative amount → next
checkpoint. The buyer independently verifies usage and cumulative pricing
before approval. The native signature authorizes the cumulative channel amount;
it does not prove model quality or commit the native program to response bytes.
The application binds the checkpoint and persists that binding privately.
A separate concurrent APPROVE RPC must not be used while execution holds the
same peer's admission lease. Management/recovery does not execute a prompt.

For the existing whole-request APPROVE exchange the expected remaining
reservation is zero. The experimental adapter profile in
[ADR 0106](../../docs/adr/0106-concurrent-channel-reservations.md) permits
a local caller to supply the exact expected remaining reservation when
validating a reply on an isolated test transport. The buyer derives that
amount from its own holds after signing. A mismatch in channel, cumulative
amount or remaining reservation fails validation. The adapter parameter is
never a peer-supplied override and does not negotiate a capability on an
existing ALPN.

The negotiated [block window](../../docs/adr/0108-interleaved-block-approvals.md)
uses `gyblos/session/7`. A seller that accepts `session_window_v1` signs the
selected `blockWindow`. A buyer verifies that signature and selects this ALPN for
PREPARE before authorizing a deposit. The journal pins the width. Reject a
missing, changed or unsupported profile on reuse. An absent field on a new
channel preserves the existing whole-response or sequential block path.
A buyer that does not recognize the field or support the signed width must
reject the offer before opening a channel. It cannot remove the field or
lower the width. Sequential operation requires a separately signed offer
without the field.

The [window negotiation vector](vectors/session-window-v7.json) starts from
the [cache quote](vectors/control-v2-cache.json). Apply the option list to
the request and offer, bind the updated request digest and set the selected
width on the offer. Check both digests before signing. A signature over the
original offer cannot authenticate the new fields.

The window reuses v4 management envelopes, v6 block encoding and signing domains.
One Iroh bidirectional stream carries each execution. The seller computes
the new cumulative total from the latest acknowledged channel total plus
the difference between the new verified request charge and the previously
accepted charge for that same request. The buyer independently checks the
difference. Only one approval can be outstanding per channel. After persisting
the acknowledgement the buyer echoes the matching ACK. For a nonterminal
checkpoint, the buyer then sends bound PROGRESS after delivering the text.
Other streams may obtain the writer while delivery waits. A reset after an
accepted prefix finalizes only that prefix when no later approval is pending.
Never send these extra frames to a session/6 peer. The window is private to
the signed offer. An opened window cannot downgrade automatically.

The terminal checkpoint is **sealed**. In its place the seller sends a `sealed`
frame with the same binding and index, the terminal checkpoint's digest, and
its usage and bill, but no text or terminal result. The buyer checks the claim
without the content: the input count equals its own count, output usage does not
decrease and stays within the request's output and context bounds, the charge
equals its own price for the claimed usage, and the request ceiling and deposit
hold. The increase over already certified output is at most the block target
plus the 8-token unstable-tail allowance, and a sealed first block may claim at
most that allowance, whether or not the request offers callable tools; a claim
beyond the bound fails unpaid with `PAYMENT_SESSION_LIMIT`. It then signs and
sends the approval
containing that digest. After the durable ACK, the seller sends the terminal
checkpoint itself. The buyer requires its digest to equal the sealed digest, its usage and bill to equal the claim,
and its independent recount, grammar and tool allowlist to pass. Only then does
it deliver the final text and result. A terminal checkpoint that is not the
reveal of an acknowledged sealed claim is invalid, and so is a reveal before the
ACK. A reveal with another digest, usage or bill fails with
`PAYMENT_SESSION_BINDING`, and one whose recount differs from the claim with
`PAYMENT_SESSION_UNVERIFIED`; the signed amount stays signed. Once the seller has
durably accepted the terminal voucher, its own request deadline no longer stops
the ACK or the reveal; only a broken stream or cancellation does. The buyer's
check of the revealed block likewise ignores channel expiry.

Only a sealed terminal and its reveal can report cached input. The count
must match even when the regular input rate applies to the full input.
On a cache-priced offer, each nonterminal checkpoint
charges all input at the cache rate, plus output to date. This is a lower
bound, so it carries no cache count. At the sealed terminal both sides apply
the reported read count or the ordinary rate if absent. The checkpoint,
sealed claim and reveal must agree on that field, including its presence.
The digest binds the usage. Durable intents retain the digest, input and
output totals and cumulative amount. A failure before sealing leaves only
previously approved amounts collectible. The native voucher format is unchanged.

A single original inference reservation remains active through all checkpoints.
If its maximum is M and its approved request charge is C, its remaining reserve
is M−C, until the terminal ACK releases the unused portion. Channel total is the
fixed pre-request total plus C. Input is charged once, and existing per-million
pricing rounds cumulative request usage once rather than each block separately.
The buyer checks all binding fields, exact index, immutable input usage and
request ceiling, monotone output usage and charges, deposit ceiling and the
independent usage/price result. No second checkpoint is accepted while one is
unacknowledged. Failure/early EOF poisons the transcript; late ACKs cannot repair
an unfinished stream.

All messages use existing four-byte big-endian canonical JSON framing and strict
UTF-8/depth/unknown-field checks. A frame retains the existing 1 MiB
response budget; delivered text retains the existing output byte limit. The
aggregate seller transcript is 1 MiB for every 4096 output tokens, or part of them,
that the request asks for. There are at most `maxOutputTokens + 1` checkpoints, retaining the
128-token execution bound; the extra checkpoint allows a terminal result after
an already approved text prefix. The original absolute deadline, ingress/egress
limits, endpoint admission and per-peer execution capacity must apply without
renewal. Cancellation stops further publication and new signing, and a failed
write may already have transmitted bytes. Never repeat the prompt.

Both sides must persist the exact financial intent before a signature or ACK
escapes. The seller preserves the highest durably accepted voucher before ACK;
the buyer records approval and acknowledgment without freeing the remaining
inference reservation early. Recovery resends only the same stored financial
attempt; it does not regenerate or persist conversation content. At most the
latest accepted and one pending checkpoint need be retained, within existing
private-file bounds. Older unresolved session formats recover under their
original digest and voucher semantics before new block execution is admitted.

Bill only stable tokenizer prefixes: the count of a growing arbitrary prefix
may decrease. A max-of-counts clamp is forbidden because it can overcharge the
final result. For the hash-pinned Qwen tokenizer, a conservative certified cut is
immediately **before** the ASCII space in `[A-Za-z0-9] `. A nonterminal
checkpoint delivers that guard space too, but does not bill it yet; the buyer
must observe the boundary before signing. Its certified billed prefix ends one
character before the delivered text. Keep only the unfinished suffix for a later
checkpoint. NFC cannot compose across this fixed
space, no pinned added token contains it, and the preceding alphanumeric regex
piece cannot grow across it. Other tokenizers need their own certified frontier
or one final exact block within current limits. An indivisible piece can reach
the existing 128-token response bound. A proposed target block size is therefore
soft, and first-block exposure includes input cost. This contract does not select
a production target without engine and round-trip measurements.

The accepted residual risk is one unapproved intermediate delivery block per
interrupted exchange, **while native settlement remains live**. The final block
moves this risk to the buyer: it pays the sealed claim before it sees the
content, so a seller that overstates usage, reveals other content or crashes
after its ACK keeps at most the amount the buyer signed. That amount never
exceeds the signed quote's `maxAtomic` for the request or the deposit. The buyer
detects an overstated claim or another reveal when it arrives. Reputation and dual-signed
receipts mitigate risk; they are not insurance or proof of blame for an unsigned
block. Host expiry triggers settlement work, not an automatic blockchain
transaction. A seller offline beyond forced-close grace can also lose older
unclaimed signed totals. No adaptor signatures, conditional cryptographic
payments, new service, protocol fee change or perfect fair-exchange claim is
introduced by this extension.

A paid request that offers callable tools stays outside that block exchange:
because its output shape cannot be certified before generation, it uses
whole-response execution. The seller therefore carries the unpaid generation of
one unapproved response on that channel. Request admission is sequential, so
another execution on the channel cannot start while that approval is pending.
The per-buyer unpaid-time budget applies to every such callable-tool execution
and to other long executions; it does not bound the execution already in
flight.

### Durable block ports and certified metering

`SessionBlockBuyer` and `SessionBlockSeller` extend the existing financial ports
without changing native voucher bytes. A `SessionBlockIntent` contains index,
checkpoint digest, cumulative usage/bill and a terminal boolean. It contains no
response text or tool arguments. The seller prepares it durably before
publishing a checkpoint; the buyer durably records the independently verified
intent before signing, then the exact voucher before sending. The seller
verifies the authenticated buyer and SDK signature and persists acceptance
before ACK. A terminal ACK alone marks the original inference complete.

The existing private session file has an explicit block-aware version 2; native
memo/voucher version 1 remains unchanged. When a buyer opens a channel in a
checkpoint-capable composition, the private record carries an empty block map
from opening even if the first request uses whole-response execution. A version
1 record becomes version 2 at that point, while a renewed version 3 record
keeps version 3. Version 1 files stay readable under existing semantics.
Enabling a fresh block request on a channel not already marked upgrades the
private record atomically only after legacy pending requests resolve. Unknown
versions or contradictory state fail closed. Older software cannot read the new
private record and must not be used to downgrade an active block session.

Each original request has a fixed channel base, its latest accepted intent and
at most one pending intent/voucher. With request ceiling M and effective signed
request charge C, the remaining reserve stays M−C until the terminal ACK. The
effective charge is the pending charge only if its voucher is durable;
otherwise it is the accepted charge. Whole-request accounting and block
accounting are disjoint, so completed totals cannot be counted twice. The
existing private-file bound, exclusive lock, SDK-operation queue and poisoning
on uncertain persistence remain in force.

Recovery can reconstruct only the exact durably verified intent, or resend its
exact saved voucher. It cannot execute a prompt, invent a new block, change the
bill or clear the original request reservation. A cancellation before the first
intent creates no recoverable approval. If signing has already begun, its
result must be saved even when cancellation prevents its publication; later
financial recovery uses that same attempt. Runtime generation ownership is not
restored from disk. After release or restart, an interrupted block request is
eligible for the existing idle close using the highest seller-accepted total,
including the existing below-threshold exception for unfinished work.

`RecountTokenizer.stablePrefix` is optional and certified only by the tokenizer
implementation that owns it. The pinned Qwen adapter verifies its public
artifacts before exposing the conservative ASCII-space frontier. The optional
target selects the earliest certified frontier reaching that cumulative count;
a large engine fragment therefore need not become an arbitrarily larger block
when an earlier safe boundary exists. Text without such a frontier requires one
terminal exact block within existing limits. Free/declared metering and legacy
whole-result verification remain unchanged by the optional port.

`RecountTokenizer.stablePrefixTracker` is optional and certified only by the
tokenizer implementation that owns it. Returning no tracker is equivalent to
omitting the port. A tracker serves one logical output stream and every result
must be identical to `stablePrefix` for the same text and target. Callers use
one tracker for append-only checkpoint generation or verification; a shorter
prefix-coherent text after an interruption keeps the same exact meaning, and an
implementation must rebuild or fall back internally rather than return a
divergent cached frontier. The port does not change the terminal recount,
sealed claim, settlement or recovery rules.

`RecountTokenizer.streamCounter` is optional and certified only by the
tokenizer implementation that owns it. A counter serves one logical stream:
every counted text must be prefix-coherent with all prior inputs (each a
prefix of one growing document), though lengths need not increase
monotonically. Implementations must return counts identical to a full recount
of the same text; the port exists only to avoid quadratic recount cost.
Settlement and buyer verification never use it.

### Opt-in duplex transport for session blocks

`gyblos/session/6` uses the validated session-v4 management envelopes for
prepare, opening, snapshot and close. Its execution parameters are also parsed
by the existing request parser, but their financial digest uses the distinct
session-v6 request domain. Existing ALPNs and signed vectors retain their bytes.
The transport option is off by default; registering session-v4 does not advertise
block execution. A host must explicitly enable it when composing a block-capable
service. The ALPN is chosen before preparing or funding a channel.

An execution keeps its send direction open. Each checkpoint is followed by one
approval on that same stream, then an ACK after durable seller acceptance. The
service cannot publish a second checkpoint while acceptance is outstanding.
The buyer independently verifies each intermediate checkpoint before calling its
durable signer, and persists the ACK before delivering the chunk to its
consumer. For the final block it verifies the sealed claim before signing and
the revealed checkpoint, including the terminal tool allowlist, before
delivery. The revealed checkpoint is followed by FIN in both directions. A partial first prompt write is already possibly sent; transport
failure never authorizes another prompt or protocol fallback.

For financial recovery, the first frame of a fresh v6 stream can be the exact
stored approval, followed by FIN. It is matched to the seller's pending or last
accepted checkpoint and verified by the existing native voucher verifier before
ACK. Repeating a last accepted approval does not discard the next unsigned
checkpoint or increase the amount. This exchange contains no inference input
and consumes no inference-rate token. It cannot resume generation or reveal a
sealed final block: if the stream breaks between the approval and the reveal,
recovery confirms the signed amount and that block's content is lost.

Both session ALPNs share DATA connection and active-query admission. Execution
consumes the existing inference quota once, not once per block. Existing
absolute request, ingress, egress and financial-operation deadlines are retained.
The first response byte may wait for generation; after it arrives, the entire
remaining frame has one ingress budget. Each approval is capped at the existing
8-KiB control-request limit; the original request plus all approvals and the
entire response transcript stay within their existing 1-MiB aggregate budgets.
Continuation lengths are also checked against the remaining aggregate budget
before their bodies are allocated or read. The first frame on a recovery stream
shares the 1-MiB initial management-frame cap; its approval-specific 8-KiB limit
is checked after parsing, since that frame can also be an opening or execution. Cancellation
poisons pending verification; no late approval or ACK may escape afterward.

### Product composition for certified response blocks

A block-capable paid session uses the same inference lifecycle, engine, input
validation and terminal tool checks as complete-response sessions. The economic
adapter replaces the final-only approval with cumulative checkpoints; it never
starts another generation. Free execution retains its own transport. Reusable-session startup explicitly enables
the block ALPN. Buyer composition uses block checkpoints for an execution only
when both its financial port and recount tokenizer support checkpoints and the
input does not offer callable tools. A request that offers callable tools uses
the complete-response protocol instead. A v6 seller refuses unsupported prefix certification before
funding; neither side falls back after a possible prompt write.

Already-created legacy channels stay on session-v4 until closed, including
financial recovery against an older seller. The financial `usesBlocks()` port
identifies an existing checkpoint journal without exposing private data. A new
unfunded channel or an existing checkpoint channel can use v6; upgrading the
buyer never strands an old v4 voucher by requiring a newer remote ALPN. In v6,
checkpointed methods use the block ALPN while declared or callable-tool
executions may use the whole-response ALPN on the same financial channel. A
channel opened under v5 uses the block ALPN for every method and can't execute,
close or recover cooperatively until both peers run v6; the seller keeps its
highest accepted voucher meanwhile. Sellers update first.

The default soft target is 64 newly billable output tokens. A terminal sealed
claim may increase certified output by at most that target plus the 8-token
unstable-tail allowance, and a sealed first block may claim at most that
allowance, whether or not the request offers callable tools. Before sealing,
when the remaining output exceeds that allowance, the seller checkpoints the
final certified prefix when one exists, at any block index. Input usage belongs
to the first nonzero charge too. The original per-request ceiling and capped
deposit continue to bound the amount. No new price, fee or per-block minimum is
introduced.

For the hash-pinned tokenizer, the stable frontier is immediately before an
observed ASCII space following an ASCII letter or digit. The space is delivered
as proof of that boundary but is not billed until a later checkpoint or the
terminal. A buyer repeats the same independent certification. It never signs
the maximum of changing prefix counts. Each bill recomputes one ceiling over
input plus the total certified output using the signed quote, and adds the
request's fixed channel base; it does not add rounded block charges or input
charges repeatedly. The terminal uses the exact independent text/tool recount.
A nonterminal signed prefix cannot exceed a valid final continuation's usage.

There is one original inference reservation until the terminal ACK or verified
channel closure. Intermediate approvals reduce its remaining allowance but do
not release it or admit another request on that seller. Before emitting an
approval, the buyer stores the exact verified intent, signs, then stores the
voucher. The seller stores the exact accepted voucher before ACK. Both stores
retain only bounded rolling metadata, never prompts, response text or tools.

Cancellation, disconnect, engine failure or a missing ACK retain the original
attempt. Recovery first checks independent settlement evidence, then can resend
only the stored approval. A nonterminal interruption closes that channel at the
highest accepted amount; it cannot continue generation, replay the prompt or
move it to another seller. If the host deadline has passed, recovery verifies
closure rather than trying to authorize fresh usage. Previously completed
requests retain their cumulative charge and the unused deposit is returned.

The one-block bound concerns the delivery/signature window, not response quality
or whether a human saw the content. It also does not insure disk loss, restored
stale backups or a seller absent for the entire on-chain withdrawal grace. An
online seller/recovery worker must still claim signed totals in time. Public
uptime and dual-signed receipts are reputation evidence, not a source of refunds;
this session composition does not yet collect dual-signed paid usage receipts.

## Session stop notice v1

`gyblos/session-stop/1` lets a buyer end its own running `gyblos/session/4` or
`gyblos/session/6` request early. It runs on its own connection, so the paid
stream stays open for the terminal and the approval.

- One bidirectional stream carries one length-prefixed canonical JSON frame each
  way, bounded by `SESSION_STOP.frameBytes`. Unknown fields, versions and
  malformed identifiers are refused.
- Request: `{ "version": 1, "channelId", "requestId" }`. Reply:
  `{ "version": 1, "stopped" }`. `stopped` is `true` only while the seller is
  running that request for the buyer that opened the connection. The notice
  names no buyer, and a notice from any other peer answers `false` and changes
  nothing.
- The notice carries no signature and no amount. It authorizes no payment: the
  stopped request ends with the ordinary terminal and bill, or is declined with
  `PAYMENT_SESSION_REQUEST_DECLINED` when nothing was delivered.
- A seller that is running no request of that peer, and has none of its requests
  waiting for a turn, closes the connection. The buyer reads that as
  `stopped: false`.
- The notice can arrive before the seller starts the request. The buyer repeats
  it, on a new connection if the seller closed the last one, until it is
  acknowledged or the answer ends.
- A seller without the protocol refuses the connection's ALPN and keeps every
  other connection.

Independent vectors are in `session-stop-v1.json`.

## Session top-up v1

`gyblos/session-top-up/1` lets a buyer raise the deposit of its own open
session channel. It runs on its own connection, so an answer in progress on
`gyblos/session/4` or `gyblos/session/6` is not delayed.

- One bidirectional stream carries one length-prefixed canonical JSON frame each
  way, bounded by `SESSION_TOP_UP.requestBytes` and `SESSION_TOP_UP.replyBytes`.
  Unknown fields, versions and malformed values close the connection.
- Request: `{ "version": 1, "channelId", "depositAtomic", "amountAtomic",
"transaction" }`. `depositAtomic` is the total deposit before the top-up and
  `amountAtomic` what it adds. `transaction` is the canonical base64 of the
  channel program's top-up, signed by the buyer, with the seller's fee payer
  still unsigned; at most `SESSION_TOP_UP.transactionBytes`.
- Reply: `{ "version": 1, "depositAtomic" }` with the confirmed total, or
  `{ "version": 1, "error": { "code" } }` with a session or paid execution code.
- The seller answers a total only after a finalized read of the channel shows
  exactly that deposit. An error does not prove that the transaction was not
  sent.
- Repeating the same request is safe. A total already confirmed is answered
  again, a deposit that already reached the chain is recorded without sending
  anything, and a sent transaction is followed, not replaced.
- After an uncertain answer the buyer repeats the same transaction. While the
  seller cannot tell whether it landed, a different one gets
  `PAYMENT_SESSION_BUSY` for five minutes, and then is accepted only if a
  finalized read still shows the previous deposit. A seller whose RPC wrongly
  reports the first one as expired can accept the second early. If both land,
  the seller keeps its confirmed total and the excess returns with the close.
- `PAYMENT_SESSION_BINDING`: another channel or previous total.
  `PAYMENT_SESSION_LIMIT`: less than 0.01 USDC, more than 1 USDC unspent
  afterwards, more than 5 USDC in total, more than 16 attempts for the channel,
  or a channel with no accepted charge yet. An attempt counts when the seller
  passes the transaction to its payment SDK, even if it is refused or fails.
  `PAYMENT_SESSION_BUSY`: a top-up of that channel is running, or a different
  one can still land. `PAYMENT_SESSION_CLOSED`: the channel is closing, closed
  or expired; a fully spent channel can close after an uncertain answer, and a
  top-up that landed returns with the close. `PAYMENT_SESSION_UNVERIFIED`: the
  transaction does not fit the seller's fee rules, the deposit on chain is
  neither the previous nor the new total, or the seller's chain read is
  incomplete. `PAYMENT_SESSION_UNAVAILABLE`: the buyer has no open session here,
  the payment SDK refused the transaction (for example, another amount), it
  failed on chain, or it is not confirmed yet. This code does not say which.
- The seller accepts the connection only from a buyer with an open session
  channel, and it takes no place in the seller's global connection pool.
- A top-up in progress keeps its connection, and a new top-up connection of the
  same buyer is refused.
- A seller without the protocol refuses the connection's ALPN and keeps every
  other connection.

Independent vectors are in `session-top-up-v1.json`.

## Paid receipt/v2: signed channel reference

`@gyblos/protocol/receipt-v2` defines an additive, paid-only attestation contract.
`SellerReceiptV2` and `BuyerReceiptV2` use `version: 2` and separate signing
prefixes `gyblos/receipt-seller/v2\n` and `gyblos/receipt-buyer/v2\n` (real LF).
Canonical JSON, hex Ed25519 signatures and SHA-256 seller digests retain the
existing format. The new vectors are `vectors/receipt-v2.json`, independently
generated with Node/OpenSSL; all receipt/v1 and receipt-channel/v1 vectors stay
unchanged.

The seller retains the common v1 observation fields, requires paid pricing
with at least one positive price, and adds this required signed `channel`:

| Field              | Meaning and bounds                                                                              |
| ------------------ | ----------------------------------------------------------------------------------------------- |
| `channelId`        | Canonical 32-byte base58 Solana channel account address.                                        |
| `payer`            | Canonical 32-byte base58 payer wallet address.                                                  |
| `baseAtomic`       | Cumulative authorization before this request's interval.                                        |
| `cumulativeAtomic` | Cumulative authorization after this request's interval.                                         |
| `protocolFeeBps`   | The channel's configured surcharge rate; whole basis points within `PAYMENT_BINDING.maxFeeBps`. |

`pricing.network` qualifies the channel address and `pricing.asset` identifies
the mint; neither is duplicated in the channel object. Later reconciliation
must independently verify account ownership by the approved channel program,
its network, mint, payer, participants and fee terms. A signature over a claimed
address is not evidence that its account exists or belongs to that program.

Amounts are canonical nonnegative u64 decimal strings. The end cannot precede
the base, and `amountAtomic = cumulativeAtomic - baseAtomic`. With
`F(x) = settlementShares(x, protocolFeeBps).feeAtomic`, the receipt requires
`feeAtomic = F(cumulativeAtomic) - F(baseAtomic)`, using the existing native
split and rounding. A rate of 400 bps retains the current 9616/384 native split:
intervals `(0, 70]` and `(70, 140]` each authorize 70 and attribute fees 2 and 3,
not two independently rounded fees of 2. This does not introduce an exact-fee
promise or change pricing. A zero interval is allowed for an uncharged attempt
at a positive advertised price; it requires zero amount and fee. Gaps between
separate receipts remain possible and must be shown, not filled.

With `cache_usage_v1`, free v1 and paid channel v2 seller receipts can include
`usage.cachedInputTokens` under the same subset rule. Only an explicit cache
rate adds `pricing.prices.cachedInputAtomicPerMtok` on a paid receipt. The
buyer checks the presence and value of the count against the terminal before
countersigning, even if the price is unchanged or rounding yields the same
amount. The buyer record binds the seller digest. See
`vectors/receipt-measured-cache.json` and `vectors/receipt-cache-v2.json`.

The buyer record keeps its observations, verdict and ordered disputes, with
version 2. Its `sellerReceiptDigest` hashes the complete v2 seller record under
the v2 seller domain, including channel, payer, interval, prices and fee rate.
Both request identities and NodeIds must match. Seller-only receipts are valid;
a buyer half is accepted only with its matching seller half. This verifies
attestations, not authorization by the payer wallet: buyer-node signatures do
not prove wallet control or independent customers. Independent metering,
verified session terms and chain evidence remain consumer responsibilities.
`amountAtomic` is usage authorization, not a claim that it has settled on chain.
No transaction is required to create or verify these historical records.

Parsers reject unknown fields at every level and detach all data before crypto
yields. Existing common-field/outcome/dispute rules are reused, with final
canonical-record caps of 2048 bytes for sellers and 1024 for buyers. There is
no expiry clock. Malformed fields use static `CONTROL_CODES.INVALID`, a foreign
version uses `VERSION`, inconsistent intervals/fees or cross-binding use
`POLICY`, invalid signatures use `SIGNATURE`, and record-size overflow uses
`LIMIT`. The codes never contain supplied content. A v1 signature, record or
half cannot be reused as v2, and there is no downgrade by removing `channel`.

The existing `gyblos/receipt/1` channel and private stores select the contract
by the seller record's version. Sellers use v1 for free requests and v2 for
contiguous paid requests. A buyer verifies the channel against its own payment
session before countersigning. No prompt, response, private key, IP, internal
endpoint, raw journal, signed payment payload or per-token billing transaction
is added to a receipt.

## Paid receipt/v3: interleaved approvals

`@gyblos/protocol/receipt-v3` covers completed, recounted streams with
noncontiguous approvals on a single channel. It adds no payment method, ALPN,
new participant or fee rule. `SellerReceiptV3` and `BuyerReceiptV3` both use
`version: 3`. The independent signing domains are
`gyblos/receipt-seller/v3\n` and `gyblos/receipt-buyer/v3\n` with a real LF.
Use canonical JSON, hex Ed25519 signatures and the SHA-256 digest of the
seller's signing bytes as in v2. The buyer binds this digest, the exact
request and both peers. The test vector is `vectors/receipt-v3.json`.

The seller uses the common v2 fields and adds a required `channel.gaps` array.
The following rules produce one canonical allocation.

- `baseAtomic` is the start of the first positive charge. `cumulativeAtomic`
  is the accepted terminal channel total. All boundaries are canonical
  unsigned decimal u64 strings.
- Each gap is a two-element array `[from, to]` denoting the excluded range
  `(from, to]`. Require 1 to 256 gaps. Starting with `previous = baseAtomic`,
  require `previous < from < to <= cumulativeAtomic` and set `previous = to`.
  This rules out empty, adjacent, overlapping and reordered gaps. The last
  gap may end at the terminal total when the terminal block itself costs zero.
- The covered ranges are each `(previous, from]` and any final positive
  `(previous, cumulativeAtomic]`. For every covered `(a, b]`, add `b - a` to
  `amountAtomic` and `F(b) - F(a)` to `feeAtomic`, using the cumulative integer
  Gyblos share from v2. Verify both totals. Usage must independently price to
  the signed amount before a node signs or countersigns.
- Each peer tracks its accepted request approvals in sequence. Each block's
  charge is the change in that request's accepted charge. Its start equals
  the accepted channel total minus that change. Coalesce adjacent ranges and
  ignore zero changes except for binding the terminal total. Require a full
  sequence and a matching terminal bill. A second allocation with equal
  totals but different bounds fails the buyer's exact comparison.
- Apply the common receipt constraints and v2 error codes. The canonical
  seller and buyer record limits are 6144 and 1024 bytes respectively, within
  the existing 8192-byte exchange frame. Missing or excessive evidence leaves
  the request without a complete receipt. Never truncate a split, invent a
  contiguous interval or downgrade its signatures.

Readers of the signed record can infer intervening amounts. Gaps carry no
other request IDs, user identifiers, vouchers or session journals. No receipt
changes settlement or proves that funds moved. Verifying a whole channel also
requires checking for holes and overlaps across all its covered ranges.

## Receipt upload envelope v1

`@gyblos/protocol/receipt-upload` defines how a node hands a batch of receipts it
is party to, plus its own timestamps, to a collector. The signed object is
`{ upload, signature }`: `signature` is hex Ed25519 by `upload.uploaderNodeId`
over the prefix `gyblos/receipt-upload/v1\n` (real LF), separate from every
receipt domain. Vectors are `vectors/receipt-upload-v1.json`, independently
generated with Node/OpenSSL; existing receipt vectors are unchanged.

| Field            | Meaning and bounds                                                                                         |
| ---------------- | ---------------------------------------------------------------------------------------------------------- |
| `version`        | `1`; any other value is `VERSION`.                                                                         |
| `uploaderNodeId` | 32-byte hex NodeId; it signs the envelope.                                                                 |
| `role`           | `seller` or `buyer` (`P2P_ROLES`).                                                                         |
| `client`         | `kind` (`seller-node`, `buyer-cli`, `buyer-desktop`, matching the role), `appVersion`, `platform`, `arch`. |
| `sentAt`         | Uploader clock, milliseconds since epoch.                                                                  |
| `nonce`          | 16-byte hex, chosen per envelope.                                                                          |
| `items`          | 1 to 50 items, one per distinct (seller, buyer, requestId).                                                |

Each item is `{ receipt, storedAt, startedAt, offer }`. `receipt` is an
unchanged receipt/v1, receipt/v2 or receipt/v3 (by its seller record version),
seller-only or paired. `storedAt` is when the uploader's private store first kept it, or
null. `startedAt` (when the buyer sent the request) and `offer` are buyer-only
and must be null from a seller. `offer` is allowed only on paid receipts and
holds the accepted offer's `issuedAt`, `expiresAt` (not earlier than
`issuedAt`), `maxAtomic` (at least the receipt's `amountAtomic`), `maxTokens`
(at least 1), `availability.observedAt` (`observedAt`) and `catalogDigest`. The
full signed offer is not uploaded because it carries the seller's endpoint
addresses.

`storedAt`, `startedAt` and `offer` are the uploader's own claims. They are
attested only by the uploader's envelope signature, never by the peer, and no
receipt record binds them. A collector must store them labelled as uploader
claims and must not derive seller pricing, reputation or settlement from them.
All times are safe integers in milliseconds since epoch. `sentAt`, `storedAt`
and `startedAt` originate on the uploader's clock. The copied offer's `issuedAt`,
`expiresAt` and `observedAt` originate on the seller's clock but are reported by
the buyer. Their inclusion in an uploader-signed envelope is not a seller
attestation of those claims. No cross-clock comparison is introduced here.

Parsing detaches the whole envelope and checks every structural rule, including
that the uploader is each receipt's seller (seller role) or buyer (buyer role),
before any crypto; signing applies the same parse. Verification then checks the
envelope signature and each receipt's own node signatures with its version's
contract. `verifyReceiptUploadEnvelope` performs only the parse and the envelope
signature, for a collector that admits a signed envelope before receipt work; it
does not verify receipts, and its caller must verify each one before trusting
it. Malformed fields and unknown keys use `INVALID`, a foreign envelope or
receipt version `VERSION`, a receipt the uploader is not party to or an offer
below the signed amount `POLICY`, a bad envelope or receipt signature
`SIGNATURE`. The `LIMIT` ceiling of 262144 canonical bytes applies to the parsed
`upload` object. The collector also caps the HTTP body before parsing.
For a page containing v3, the node first requires a successful
`HEAD /v1/health` response advertising `Gyblos-Receipt-Version: 3`. The node
limits such batches to 32 items to fit the byte ceiling. Without this
capability it retains v3 entries and can continue to upload older formats.

The contract has no clock and no audience: freshness, nonce replay, the target
network or environment, rate limits applied before verification (a valid
envelope costs up to 101 Ed25519 verifications) and storage belong to the
collector. Node keys are free to create, so receipts where seller and buyer are
the same entity, or self-made buyers, are not excluded here; the collector must
flag them. Nothing here sends, stores or schedules an upload. No prompt,
response, IP, endpoint address, key or payment payload is added.

## Receipt upload envelope v2

`@gyblos/protocol/receipt-upload-v2` adds an exact-quote reference without
changing receipt-upload/v1, either receipt record version or existing vectors.
The envelope has `version: 2` and its own signing domain
`gyblos/receipt-upload/v2\n` (real LF). New vectors are
`vectors/receipt-upload-v2.json`, generated independently with Node/OpenSSL and
synthetic keys. The separate synthetic quote in that fixture is an oracle input,
not an uploaded field.

The v1 structural, party-binding, role, duplicate, amount and timestamp rules
remain. Each non-null buyer paid `offer` additionally requires `offerDigest`,
exactly 32 bytes of lowercase hex. When quote metadata is unavailable, `offer`
stays null; a producer must not invent a reference. Seller/free items keep their
existing null-offer rules. The parsed v2 `upload` has the same 262144-byte cap,
checked after including the reference. Unknown fields and accessors are rejected
rather than stripped during v2-to-v1 validation; only this validated extension
is removed internally, then restored to the detached parsed result. All fields
are included in the v2 envelope signature.

The reference is defined as:

```text
offerDigest = lowercase_hex(SHA-256(
  UTF8("gyblos/signed-inference-offer/v2\n" + canonicalJson(parseOfferV2(offer)))
))
```

`offerDigestV2` in `@gyblos/protocol/offer-v2` snapshots and validates the full
offer record before hashing. The preimage contains every quote field, including
endpoint fields; it excludes the detached owner signature. It does not hash a
redacted projection, six facts or an execution request. `buildReceiptUploadOfferV2`
returns those six existing facts and this reference from the same detached
quote snapshot, without returning its endpoints, owner signature or full record.
It accepts historical quotes without checking the current clock. The caller
must independently verify signature/identity, validity at execution and the
association with its receipt before retaining this safe projection. Quote and
receipt `requestDigest` identify control and execution requests under different
domains and must not be equated.

Both the reference and copied facts remain buyer-reported claims. A collector
without the original quote cannot authenticate them or verify that the facts
match the hash. This reference enables matching known quote records; it is not
settlement proof, anonymity or a hiding commitment. Equal quotes correlate, and
known candidate records can be tested against an unsalted hash. Keep the
reference private with receipt metadata, not as public per-buyer activity.
Clock provenance is unchanged: envelope/store/start times come from the uploader;
copied offer times come from the seller's clock and are reported by the buyer.

`parseReceiptUploadV2`, `signReceiptUploadV2`,
`verifyReceiptUploadEnvelopeV2` and `verifyReceiptUploadV2` are version-specific.
The envelope-only verifier leaves each receipt signature to the collector's
classifier; the full verifier checks every receipt too. Existing v1 APIs remain
strictly v1. A collector accepting both must dispatch on a validated version and
never silently drop `offerDigest`; a v1 upload has no exact-quote reference.
Re-signing as v2 is explicit, not a conversion preserving the old signature.

This remains a contract, not uploader or Worker wiring. Producers must capture
the projection while they still hold the independently accepted quote; its
reference cannot be recovered later from the six facts or a receipt alone.
No endpoint, prompt, response or payment payload is added to an upload, and
freshness, nonce replay, pre-verification admission and private storage remain
collector responsibilities.

## Observation upload envelope v1

`@gyblos/protocol/observation-upload` defines how a node hands a batch of its
own content-free telemetry events to a collector, such as a buyer's unserved
demand or observed latency. The signed object is `{ upload, signature }`:
`signature` is hex Ed25519 by `upload.uploaderNodeId` over the prefix
`gyblos/observation-upload/v1\n` (real LF). Vectors are
`vectors/observation-upload-v1.json`.

`upload` has exactly the fields `version` (`1`; any other value is `VERSION`),
`uploaderNodeId`, `role`, `client`, `sentAt` and `nonce`, with the same rules as
[receipt upload envelope v1](#receipt-upload-envelope-v1), plus `events`: 1 to
200 plain JSON objects. The canonical `upload` is at most 262144 bytes, otherwise
`LIMIT`.

This contract owns shape, bounds and the signature only. Each event is copied
through canonical JSON and not interpreted here; the collector validates event
semantics with core's telemetry projection.

## Identity claim v1

`@gyblos/protocol/identity-claim` defines how a node names an external account
it controls. The signed object is `{ claim, signature }`: `signature` is hex
Ed25519 by `claim.nodeId` over the prefix `gyblos/identity-claim/v1\n` (real
LF). Vectors are `vectors/identity-claim-v1.json`.

`claim` has exactly the fields `schemaVersion` (`1`; any other value is
`VERSION`), `kind` (`github`), `nodeId` (64 lowercase hex), `account`, `gist` and
`issuedAt` (a non-negative safe integer, milliseconds). `account` is a lowercase
GitHub login (`^[a-z0-9](?:-?[a-z0-9])*$`, at most 39 characters) and `gist` a lowercase hex gist
id of 20 to 32 characters. Both are set, or both are `null`, which cancels the
node's claim; anything else is `INVALID`.

The claim is one half of a two-way binding. The other half is a gist owned by
`account` whose file `gyblos-proof.txt` (`IDENTITY_CLAIM.proofFile`) contains,
on a line of its own, the proof line `gyblos-node=<nodeId>` (`githubProofLine`). This contract owns shape and the
node signature only; checking the gist, freshness and replay (keeping the newest
`issuedAt` per node) belong to the verifier, such as the discovery index. It is
not part of any public discovery record, so record parsers are unchanged.

## Profile claim v1

`@gyblos/protocol/profile-claim` defines a seller's optional public display
name. The signed object is `{ claim, signature }`: `signature` is hex Ed25519 by
`claim.nodeId` over the prefix `gyblos/profile-claim/v1\n` (real LF). Vectors
are `vectors/profile-claim-v1.json`.

`claim` has exactly the fields `schemaVersion` (`1`; any other value is
`VERSION`), `nodeId` (64 lowercase hex), `name` and `issuedAt` (a non-negative
safe integer, milliseconds). `name` is `null`, which clears the node's name, or
a name already in the canonical form `parseSellerName` returns; any other value
is `INVALID`.

`parseSellerName` is the one rule every producer and verifier uses. In order:

1. The input is a string of at most 256 UTF-16 code units. It is
   NFKC-normalized, and the typographic apostrophes U+2019, U+02BC, U+02BB and
   U+05F3 become `'`.
2. Any control, format, private use, surrogate, unassigned, line or paragraph
   separator or default-ignorable character (bidi controls, zero-width
   characters including ZWNJ and ZWJ, variation selectors, Hangul fillers) is
   `characters`. Any enclosing mark (`\p{Me}`) or decorative mark is `marks`:
   U+0305, U+0332, U+0333, U+0334 to U+0338, U+033F, U+035C to U+0362, U+1AB0
   to U+1AFF, U+20D0 to U+20FF and U+FE20 to U+FE2F.
3. Each run of space separators becomes one space and the ends are trimmed. The
   result must have 1 to 32 code points (`length`).
4. It may hold only letters (`\p{L}`), nonspacing and spacing marks (`\p{Mn}`,
   `\p{Mc}`), numbers (`\p{N}`), spaces and `-`, `_`, `.`, `'`, with at least
   one letter or number. Modifier letters (`\p{Lm}`, such as `ˇ`) are refused,
   except `々`, `ー`, `ゝ`, `ゞ`, `ヽ` and `ヾ`; so are small capital letters
   (such as `ɢ ʏ ʙ ʟ ᴏ ꜱ`) and the check-like letters U+2C71 `ⱱ` and U+2C74 `ⱴ`
   (`characters`). Emoji, symbols such as check marks, and punctuation such as
   the middle dots `·` and `・` are never accepted.
5. A mark must follow a letter or another mark (never at the start, after a
   space, a digit or punctuation), with at most 3 marks in a row counted on the
   NFD form (`marks`).
6. Every letter, mark and non-ASCII number must belong to the Recommended
   scripts of UTS #31 (Table 5: Arabic, Armenian, Bengali, Bopomofo, Cyrillic,
   Devanagari, Ethiopic, Georgian, Greek, Gujarati, Gurmukhi, Han, Hangul,
   Hebrew, Hiragana, Kannada, Katakana, Khmer, Lao, Latin, Malayalam, Myanmar,
   Oriya, Sinhala, Tamil, Telugu, Thaana, Thai, Tibetan) by its
   Script_Extensions, and all of them must share one script, as in UTS #39
   Highly Restrictive: one script, or Latin with Han, Hiragana and Katakana,
   Latin with Han and Hangul, or Latin with Han and Bopomofo. Characters whose
   extensions include Common or Inherited are always allowed; ASCII digits are
   not checked. Anything else is `scripts`, so Lisu, Cherokee or Coptic letters
   and digits of another script are refused.
7. On a skeleton of the name (NFD with marks removed, lowercase, without
   spaces, `_`, `.`, `'` and `-`, with Latin look-alike letters such as `ɡ`,
   `ɑ`, `ł`, `ø`, `ƒ`, `ʋ`, `ɩ` and `ꞵ` read as their base letter, `0` and the
   zero digits of Devanagari, Bengali, Gujarati, Malayalam, Thai, NKo and
   U+3007 read as `o`, `5` as `s`, and `1`, `i`, `ı` and `ǀ` all read as `l`)
   it must not contain the skeleton of `gyblos`, `verified`, `verificado`,
   `official` or `oficial` (`reserved`).

Issues are `length`, `characters`, `marks`, `scripts` or `reserved`.

The name is self-chosen: it is not unique, and nothing verifies it. This
contract owns shape and the node signature only; freshness and replay (keeping
the newest `issuedAt` per node) belong to the verifier, such as the discovery
index. It is not part of any public discovery record or offer, so record and
offer parsers are unchanged.

## Model verification v1

`@gyblos/protocol/model-verification` defines the signed result of the model
verifier ([docs/model-verifier.md](../../docs/model-verifier.md)). The signed
object is `{ result, signature }`: `signature` is hex Ed25519 by the public key
behind the base58 address `result.verifier`, over the prefix
`gyblos/model-verification/v1\n` (real LF). Vectors are
`vectors/model-verification-v1.json`.

`result` has exactly these fields; any other value is `INVALID`, and a
`schemaVersion` other than `1` is `VERSION`:

| Field           | Value                                                                                     |
| --------------- | ----------------------------------------------------------------------------------------- |
| `schemaVersion` | `1`                                                                                       |
| `verifier`      | The verifier's base58 address                                                             |
| `seller`        | `{ owner, nodeId }`: the seller's owner address and 64-hex NodeId                         |
| `selection`     | The declared model selection, as in control quotes                                        |
| `challengeSet`  | `{ id, version, digest }`: identifier, positive version, SHA-256 hex of the canonical set |
| `reference`     | `{ model, digest }`: the reference model's identifier and 64-hex digest                   |
| `evidence`      | The counts, rule, nonce and answer digests described below                                |
| `verdict`       | `pass`, `fail` or `inconclusive`                                                          |
| `issuedAt`      | A non-negative safe integer, milliseconds                                                 |

`evidence` has exactly `prompts` (1 to 64), `answers` (at most `prompts`),
`checks` (at most 16,384, and at least `answers`, since every scored answer has a
check), `deviations` (at most `checks`), `deviantAnswers`
(answers with at least one deviation: at most `answers` and `deviations`, and at
least 1 when `deviations` is positive; every answer that is not deviant needs a
clean check, so `checks - deviations ≥ answers - deviantAnswers`), `minimumChecks` (positive),
`honestRatePpm` (1 to 500,000 parts per million), `falsePositivePpm` (1 to
999,999), `failAt`, `nonce` (64 hex) and `answerDigests` (one SHA-256 hex digest
per answer, so its length is `answers`).

The unit of the test is the answer: checks of one answer read the same text and
are not independent. `failAt` must equal `modelVerificationFailAt(answers,
honestRatePpm, falsePositivePpm)`: the smallest count k ≥ 1 whose probability of
k or more deviant answers under a binomial distribution with the honest rate is
at most the false positive bound. The verdict must equal
`modelVerificationVerdict`: `fail` when `deviantAnswers ≥ failAt`, else
`inconclusive` when `answers < prompts` or `checks < minimumChecks`, else
`pass`. A result that disagrees with either is `INVALID`. `failAt` is computed
exactly with integers: the tail numerator over the shared denominator
1,000,000^answers, compared with the bound without rounding.

The parser checks only that the rule values are in range. A consumer must
compare `minimumChecks`, `honestRatePpm` and `falsePositivePpm` with the rule of
the challenge set named by `challengeSet.id`, `version` and `digest` before it
trusts a verdict.
