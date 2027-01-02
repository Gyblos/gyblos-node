# Usage receipts

A usage receipt is a content-free, signed record of one inference: which seller
and buyer, which model, how many tokens and bytes, how long it took, how it
ended and, when paid, the price and charge. The seller signs it and the buyer
can countersign it. Receipts never contain prompts, answers, keys or endpoint
addresses.

An ordinary free request can produce a `receipt/v1` record. A paid
[session](payment-sessions.md) can produce a `receipt/v2` record, which
identifies the channel that authorized the request. A channel can carry many
requests. A completed [interleaved request](#concurrent-block-receipts) can
produce a single `receipt/v3` with the exact ranges it used. The
[protocol specification](../packages/protocol/SPEC.md) defines all three records
and their upload envelopes.

Welcome requests use private [credit reports](free-credits.md) and skip the
receipt publisher. A managed HTTPS purchase uses the gateway's private operation
and settlement records. For native purchases by a shared buyer, a receipt
identifies the operator's buyer and payer. Only the gateway maps a purchase to a
customer account and API key. These differences make receipt counts unsuitable
for measuring total gateway traffic or unique customers.

When peers [negotiate `cache_usage_v1`](payment-sessions.md#cache-reads), the
signed seller record for a free or paid answer can include
`usage.cachedInputTokens`, a subset of `usage.inputTokens`. A paid record can
also include `pricing.prices.cachedInputAtomicPerMtok`. The buyer checks the
read count against the result before countersigning. Omission and measured zero
must match exactly, even at the regular input rate. An answer cut before the
engine reported its reads, with a quoted cache rate, records its whole input as
that count, because it is
[charged at that rate](payment-sessions.md#block-checkpoints). A signature binds
the reported count without proving physical reuse. Neither the cached text nor
the seller's local seven-day summary appears in the receipt. The public catalog
keeps its ordinary input and output rates. Upstream costs and margin targets
stay private. A measured read still counts once toward input totals.

## Lifecycle

1. **Sign.** After an execution, the seller builds a receipt from its own
   measurements and signs it with its node key. It stores this seller-only
   receipt in its role's private receipt store.
2. **Exchange.** The buyer fetches the seller's receipt over the receipt channel
   (`gyblos/receipt/1`, methods `receipt.get` and `receipt.confirm`). It checks
   the receipt against its own view of the execution, signs its observation and
   sends the pair back. Both roles store the countersigned pair. The seller
   stores its receipt in the background after the answer. A lookup arriving
   during that write can wait for it within its own deadline. The background
   write budget is the larger of the buyer's two-second exchange budget and 500
   ms per seller request slot. An expired write remains counted against the
   concurrency limit until the underlying work stops. Persistence failure cannot
   withdraw an answer, repeat the request or change the signed charge.
3. **Upload.** In release builds, each role's uploader sends its pending
   receipts in signed batches to its Solana network's metrics collector
   (`COLLECTOR_URLS` in `@gyblos/config/collector`):
   `https://collector.gyblos.com/v1` on devnet and
   `https://collector-mainnet.gyblos.com/v1` on mainnet. A role whose network is
   not a known Solana network uploads nothing, unless `GYBLOS_COLLECTOR_URL` is
   set.
4. **Classify.** The metrics collector verifies both signatures and counts each
   receipt as bilateral, disputed or seller-only, and free or paid. It never
   publishes individual receipts.

Receipt work runs beside inference and payments and never changes them. A
receipt failure never retries a prompt, blocks an answer or alters a payment.
Control queries and receipt calls have their own admission and don't hold a
generation slot.

## What leaves your machine

Release builds upload receipts with no setting to turn it off. They also upload
content-free telemetry observations, which `GYBLOS_OBSERVATIONS=off` turns off.
`GYBLOS_COLLECTOR_URL` points the uploader at another collector; it must be
`https`, or `http` on a loopback host. A build without a release version uploads
only when `GYBLOS_COLLECTOR_URL` is set, so tests and development stay offline.

The
[uploader section of metrics-collector.md](metrics-collector.md#uploader-nodes)
owns the exact fields sent, pacing, retries and failure handling. The receipt
privacy policy is in [public decisions](public-decisions.md).

## What a receipt proves

| Term                    | Meaning                                                                                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Seller-only             | Signed by the seller only. The buyer disconnected or never confirmed. It is never treated as countersigned.                                                               |
| Agreed (bilateral)      | Both node keys signed, and no comparable measurement differs.                                                                                                             |
| Disputed                | The buyer's known input or output token count, or output bytes, differ from the seller's.                                                                                 |
| `declared`, `recounted` | Whether the seller reports the engine's own token count or recounts it with the pinned tokenizer.                                                                         |
| Paid fields             | Prices, network, asset, charge and fee for a payment-session request.                                                                                                     |
| Channel                 | Paid receipts include the channel address, payer wallet, cumulative authorization bounds and fee rate. A v3 record also lists the amounts between this request's charges. |

A signature attests what its signer claims, not that the usage is true:

- "Agreed" means two node keys agreed. Node keys are free, so it doesn't show
  that two independent parties exist.
- A buyer's unknown token count stays `null`, even if the seller declared one.
  Different timings are kept but not disputed.
- A paid receipt doesn't prove settlement. A cumulative payment voucher is not a
  receipt either.
- Receipts are historical evidence and have no expiry.

## Construction API

`@gyblos/core/receipts` builds receipts. It is pure: no clock, randomness,
filesystem, transport, engine or payment. Callers inject their node signer.

- `buildFreeSellerReceipt(input)` validates a seller record with free pricing
  and zero amounts. `createFreeSellerReceipt(input, signer)` returns the signed
  seller-only envelope; the signer must match the seller NodeId.
- `buildFreeBuyerReceipt({ seller, context, observed })` verifies the seller's
  signature and requires the seller record to match the buyer's own
  `ReceiptExecutionContext` exactly: request ID, request digest, both NodeIds,
  owner, model selection, reasoning and streaming mode. The context comes from
  the buyer's verified execution, never from the received receipt.
  `createFreeBuyerReceipt(input, signer)` adds the buyer's signed observation.
- `buildPaidSellerReceipt`, `createPaidSellerReceipt`, `buildPaidBuyerReceipt`
  and `createPaidBuyerReceipt` use a validated payment block with pricing,
  `amountAtomic`, `feeAtomic` and the session's `channel`. The builders choose
  v3 when the channel includes `gaps` and v2 otherwise. The covered ranges must
  total `amountAtomic`. Each range contributes the difference of the channel's
  fee shares across its boundaries. The paid buyer compares the channel, payer,
  every range and the fee rate with its own payment session and refuses to
  countersign any mismatch. A recounted record's `amountAtomic` must equal the
  price of its usage. A declared record may have a lower amount when the bill
  reaches the request's `maxAtomic`, never a higher amount. The paid buyer
  builders also take the quote's `metering` and refuse a seller record that
  names another, so a declared sale cannot be published as recounted. A declared
  record's usage is the seller's bounded count, which the buyer did not recount:
  read `metering: declared` as unverified usage.
- `receiptTextSizes(input, output)` returns UTF-8 byte and Unicode code-point
  counts and keeps no text.

Rules for callers:

- Supply measurements from the authenticated execution: actual usage, sizes,
  timing and outcome. Admission estimates and unused reservations are not usage.
  Never invent a count you don't have.
- The protocol requires known input and output token counts, so an attempt
  without them can't be attested.
- The buyer's digest covers the seller's signing bytes, not the request digest.
- Invalid signatures, context mismatches and malformed observations never reach
  the buyer's signer. Errors use static protocol codes and never echo input.

## Concurrent block receipts

A paid, recounted offer without tools can negotiate `session_window_v1`. The
private signed offer includes both this option and `blockWindow`. The
[public seller policy](../packages/protocol/SPEC.md#seller-policy-declaration-v1)
does not activate the window. Without agreement a new channel uses the existing
sequential path.

Each peer tracks the accepted approvals of its own request in order. A
reservation alone carries no charge. For each block, subtract the previous
request charge from the current request charge. Subtract this increase from the
signed channel total to recover the block's start. Merge adjacent ranges. Use v2
if all charges are contiguous. Use v3 when another request increased the channel
total between two approvals. A terminal block can add zero and still bind the
final cumulative total.

At a protocol fee of 400 basis points, these four approvals produce three
receipts. Each fee is the difference of the integer-rounded Gyblos share at the
two boundaries.

| Request | Channel range | Gross atomic units | Fee atomic units |
| ------- | ------------- | -----------------: | ---------------: |
| First   | (0, 90]       |                 90 |                3 |
| A       | (90, 126]     |                 36 |                1 |
| B       | (126, 216]    |                 90 |                4 |
| A       | (216, 270]    |                 54 |                2 |

The seller signs one v3 record for A with bounds 90 and 270 and
`gaps: [["126","216"]]`. The gross charge for A is 90 and its fee is 3. Together
the receipts cover 270 atomic units including 10 in fees. Treating A as (180,
270] would overlap B and shift one fee unit to A. The
[concurrent receipt tests](../tests/paid-session-receipts.test.ts) check the
allocation independently on both sides.

A completed split requires a full sequence and a matching accepted terminal
bill. More than 256 gaps, more than 6144 canonical bytes for the seller record,
an interruption or missing evidence can leave a request without a receipt. Never
truncate the list or fill missing ranges from timing, reservations or the last
channel total. Signed charges remain valid. The
[wire definition](../packages/protocol/SPEC.md#paid-receiptv3-interleaved-approvals)
and [ADR 0112](adr/0112-split-receipts.md) describe the limits.

## Rolling out split receipts

1. Upgrade the metrics collector and every private reader that consumes its
   records. Check that `HEAD /v1/health` returns `Gyblos-Receipt-Version: 3`
   through the configured proxy. The existing receipt table holds v3 and needs
   no new column.
2. Upgrade seller and buyer nodes before using the shared block window. A buyer
   sends `acceptVersion: 3` only when its own approval history contains gaps. An
   older reader gets no split record. The collector's capability check runs only
   for upload pages containing v3. Without confirmation the uploader leaves v3
   pending and keeps processing older formats.
3. Check each side's receipt status and pending capacity. A journal containing
   v3 requires a compatible reader. Even an archived v3 entry remains part of
   the journal after upload. For rollback use a build with v3 read support and
   leave the role directory intact. An older binary cannot replay that journal.
   Never delete or rewrite receipts or payment records to downgrade. The
   [delegated ledger](adr/0107-managed-approval-recovery.md) also needs a reader
   that understands any proven releases already stored.

## Local store and upload cursor

`@gyblos/node/receipts` is each role's private receipt store, in the role's
`receipts/` directory. The seller daemon and the shared buyer (CLI and desktop
app) open it at startup. `gyblos seller status` shows its health, capacity and
failures.

- A saved receipt stays pending until the uploader's acknowledgement.
  `listPending(limit)` returns the oldest pending receipts with a fingerprint of
  each signed envelope. `markUploaded(cursor, confirmedAt)` is a
  compare-and-swap on that fingerprint.
- A later buyer confirmation keeps the original `storedAt` and returns the pair
  to pending, so an old seller-only acknowledgement can't acknowledge the pair.
- Pending capacity is 16,384 receipts or 64 MiB. Each v1 or v2 entry reserves 4
  KiB and each v3 entry 8 KiB so a seller-only body can grow into its
  countersigned pair. At that limit new writes fail with `RECEIPT_STORAGE_FULL`
  and existing receipts are kept; the `rejectedWrites` counter counts failed
  write attempts.
- Only uploaded receipts are pruned, by the 256-receipt, 1 MiB and seven-day
  history limits.
- The store is an append-only private journal, synced before each write succeeds
  and compacted atomically within 128 MiB. A torn final line from a crash is
  discarded on the next write.

## Collector policy

`@gyblos/core/public-receipts` is the policy the metrics collector runs. It
verifies a receipt from either party (node signatures and cross-binding), keeps
a detached copy and classifies it. It refuses a buyer whose disputed fields
don't match its own observations.

Each receipt is keyed by seller NodeId, buyer NodeId and request ID. The first
accepted version stays stored and keeps counting:

- A buyer half completes a stored seller-only receipt.
- A different seller record under the same key, including a changed request
  digest, is a seller conflict. A second, different buyer attestation is a buyer
  conflict. A seller can't erase a buyer's dispute by signing again, and the
  conflict is evidence against the side that signed it.

The collector side (endpoints, storage, aggregates) is documented in
[metrics-collector.md](metrics-collector.md).

## Upload envelopes

Nodes upload with the signed "Receipt upload envelope v1" contract. The additive
`receipt-upload/v2` contract adds a buyer-declared reference to the exact paid
quote: `buildReceiptUploadOfferV2` projects an accepted quote to six facts plus
a SHA-256 reference, without endpoint addresses or the owner signature. Neither
the uploader nor the metrics collector uses v2. Its offer times come from the
seller's clock and stay buyer-reported claims, not proof of identity, settlement
or truthful metadata.

## Local receipt receiver

`apps/receipt-collector` is a standalone, loopback-only receiver for
countersigned free receipt pairs, for research collection with explicit buyer
consent. It is not the metrics collector, and buyers and sellers never upload to
it on their own. It composes the core policy below with a private file store.

### Receiver policy

`prepareCollectedReceipt(body)` in `@gyblos/core/receipt-collector` validates
one canonical JSON `{ seller, buyer }` pair, and
`createPrivateReceiptCollector(store).collectEntry(entry, signal?)` admits the
prepared entry for storage. Preparation checks:

- non-empty bytes, at most 4096 bytes and depth 16, strict UTF-8 and canonical
  JSON (no duplicate keys, trailing data or other whitespace);
- both node signatures, request and peer linkage, and the buyer's binding to the
  seller receipt digest;
- free pricing only, with a mandatory buyer attestation whose dispute fields
  match its real discrepancies.

Disputes are kept as disputes. The policy makes no RPC or index queries, checks
no owner–NodeId registry binding and applies no freshness rule. Preparation is
the caller's responsibility; each collector instance admits at most four active
storage calls with no queue. Results are `STORED` or `DUPLICATE`, and errors use
the static `RECEIPT_COLLECTOR_CODES`. Cancellation is checked before admission
and before storage; a commit that already happened is not rolled back, so retry
only the identical receipt, never the prompt.

The injected `PrivateReceiptStore.insert(entry, signal?)` must atomically return
`INSERTED`, `IDENTICAL`, `CONFLICT` (keeping the first pair) or `FULL` (without
eviction). The key is `[sellerNodeId, buyerNodeId, requestId]` and excludes the
request digest, so re-signing a request ID with a new digest conflicts instead
of counting twice.

### File stores

Two private file backends in `@gyblos/telemetry-file` implement that port. Only
the receiver opens them; normal node startup never does.

| Entry               | Behavior                                                                                                                          |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `receipt-store`     | `createReceiptFileStore` creates a new snapshot; `openReceiptFileStore` requires an existing valid one.                           |
| `retained-receipts` | Adds replay markers and records a `retentionMs` policy (at most seven days) that must match on reopen. Keeps bodies indefinitely. |

Both stores:

- hold at most 256 entries and a 1 MiB snapshot, return `FULL` at the limit and
  never evict, prune or reset;
- take one process lock for the store's lifetime, with at most four admitted
  writes (extra calls fail `BUSY`);
- re-verify every stored pair on open and refuse a corrupt snapshot or an
  orphaned stage file;
- write a full staged snapshot, sync it and rename it atomically, using 0700
  directories and 0600 files.

They are not encrypted, not rollback-resistant (a restored older snapshot goes
undetected), validated on POSIX only, and not a multi-host or hostile-process
defense. Ordinary macOS `fsync` doesn't guarantee power-loss durability.

### Standalone local receiver

The receiver binds only `127.0.0.1` and accepts exactly `POST /v1/receipts`.
There are no read, health, delete or admin routes.

- **Access.** Each grant has one buyer NodeId, one random 32-byte token (64
  lowercase hex characters) and `consent: true`. Obtain the buyer's consent
  before you add the grant; the flag records it but doesn't prove it. The
  receiver checks `Authorization: Bearer TOKEN` before reading the body, then
  requires the verified buyer attestation to match the grant. Changing grants
  needs a restart.
- **Requests.** `Content-Type: application/json`, no content encoding, at most
  4096 bytes. Seller-only, invalid or conflicting pairs are refused. Replies
  carry only `status: stored` or `status: duplicate`, or a static `COLLECTOR_*`
  code. A foreign `Host` gets an empty 421, and browser `Origin` or
  `Sec-Fetch-Site` requests are refused.
- **Limits.** 16 connections, four active requests, one active request per
  buyer, ten requests per buyer per minute, 120 per minute in total and 32
  grants. Every response closes its connection. The deadline is five seconds
  from complete headers.

Loopback is not authentication: another process of the same OS user can read the
configuration and reach the port.

### Start the receiver

1. Create a private configuration file (mode 0600, in a directory you control).
   Use placeholders only in shared examples:

   ```json
   {
     "version": 1,
     "path": "/ABSOLUTE/PATH/receipts.json",
     "create": true,
     "retentionMs": 604800000,
     "principals": [
       {
         "buyerNodeId": "BUYER_NODE_ID",
         "token": "RANDOM_64_HEX_TOKEN",
         "consent": true
       }
     ],
     "port": 4100
   }
   ```

   Replace `BUYER_NODE_ID` with the buyer's lowercase NodeId and
   `RANDOM_64_HEX_TOKEN` with a fresh random token. Set `create` to `true` only
   the first time, then to `false`. Never reuse a wallet or node key as a token,
   and never put tokens in command-line arguments, fixtures or logs.

2. Start the receiver with the file's absolute path:

   ```sh
   GYBLOS_COLLECTOR_CONFIG=/ABSOLUTE/PATH/collector.json pnpm --filter @gyblos/receipt-collector start
   ```

   The output is similar to the following:

   ```text
   {"ok":true,"loopback":true}
   ```

   A failure prints `{"ok":false,"code":"..."}` with a static code. The
   entrypoint takes no arguments and loads no `.env` file.

Programmatic hosts can call `startLocalCollector` with explicit options and own
its `close()`. Close stops admission and waits up to five seconds for admitted
work; it never breaks a lock.

## Related

- [Metrics collector](metrics-collector.md)
- [Payment sessions](payment-sessions.md)
- [Public decisions](public-decisions.md)
- [Protocol specification](../packages/protocol/SPEC.md)
