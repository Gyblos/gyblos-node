# Analytics Data Health and the paid pilot

Internal acceptance criteria for the
[analytics plan](gateway-analytics-plan.md). Keep the four sections current with
every relevant change. Record synthetic inputs, test paths, expected failures,
successful checks, units and limits of each result. An implementation or local
test never authorizes rollout.

## Delivery integrity

The [private panel](../apps/analytics-admin/src/health.tsx) compares the
previous complete UTC day across all providers, regardless of the selected
provider or trend period. The interval includes its start and excludes its end.
The Gateway counts eligible records directly in its own database. Analytics
counts accepted facts in its separate database. Both sides must independently
have ten distinct participating accounts. A shared node, wallet, key or session
does not establish account cardinality.

| Measurement              | Source and interpretation                                                                                                                                                                                                                                                               |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Expected                 | [Committed sources](../apps/gateway/src/edge/product-sources.ts) for current consenting accounts on the allowlist. Count signups, policy-backed key issues and revocations, successful external and Playground completions, new credit orders and independently matched posted credits. |
| Waiting to stage         | Expected sources without a matching durable delivery row at the same event time.                                                                                                                                                                                                        |
| Awaiting acknowledgement | Staged records still lacking a successful acknowledgement. A lost acknowledgement can leave a received record here.                                                                                                                                                                     |
| Received                 | Unique facts keyed by event name and operation. The receiver rejects a conflicting replay atomically. A valid identical retry increments the replay count.                                                                                                                              |
| Duplicates ignored       | Additional valid deliveries of those facts. They never increase the conversion or consumption count.                                                                                                                                                                                    |
| Delayed                  | Facts first received at least one hour after occurrence. Replaying preserves the original reception time.                                                                                                                                                                               |
| Coverage                 | Received divided by expected. Keep values above 100% visible. A missing or suppressed denominator has no percentage.                                                                                                                                                                    |
| Agreement                | The two sides compare a SHA-256 digest of the ordered per-participant, per-event count, first time, last time, sum of millisecond offsets, smallest and largest operation UUID within the day. The service boundary carries the digest and totals only. HTML omits the digest.          |

Clicks depend on the browser. Temporary sessions and linked visits have their
own expiry. Exclude all three from this independently reconstructible check.
Exclude interruptions and cancellations from completion counts, including a
stream interrupted after HTTP 200. Count every eligible event. Check at most
8,192 participant and event combinations in a day, suppressing larger sets. A
substituted operation for a single completed call changes the fingerprint even
at the same timestamp. Substitutions preserving all moments and both UUID bounds
in a larger group can remain invisible. A match establishes aggregate agreement
for the selected population. It cannot prove every individual event, client-side
intent, adoption by direct buyers or all historical periods.

The [scanner](../apps/gateway/src/edge/product-sync.ts) resumes in start-time
and row order. A late insertion behind the cursor is caught by the overlap or a
fresh sweep. The five-minute schedule can attempt at most 294,912 sends in a day
at 16 batches of 64 per invocation. Replays consume capacity. Enable and monitor
the separately provisioned single-consumer queue before accepting higher loads.
Bind `ANALYTICS_QUEUE` on the Gateway to its own private queue and use a single
serial consumer in that Worker. Persist the outbox before posting the wake-up.
Keep retries bounded and leave the five-minute sweep active even with the queue.
Wakeups carry a constant and can be repeated or lost. They confer no authority
to admit an inference, spend or acknowledge a payment.

### Respond to a warning

1. Check the cutoff, collection switches, independent minima and last complete
   scan. Unsupported, incomplete or differently dated evidence stays unverified.
   The scanner is overdue after 15 minutes. An unfinished sweep does not advance
   the complete timestamp.
2. Inspect pending stage and acknowledgement counts, the erasure backlog, late
   receipts and replays. Keep the same operations when delivery resumes. A
   pending acknowledgement is compatible with 100% received.
3. After an outage, compare again after the queue drains and a full sweep
   completes. A gap remains if an unconfirmed operation expired or the last
   complete scan predates the first retained UTC day. The Gateway keeps today
   and 29 preceding UTC days. For example, a scan on January 1 at 18:00 UTC can
   miss entries when the scanner resumes on January 31 at 01:00 UTC. The January
   1 partition may already be gone. The warning remains relevant to the 90-day
   analysis horizon. Withhold affected cohort claims until independent
   reconstruction establishes their coverage.
4. If counts or summaries still disagree, compare the restricted source records
   within their owners. Never copy account identifiers, prompts, credentials,
   journals or individual signed material into telemetry, logs or a ticket.

### Private report preparation

Verify each database against the [upgrade guide](gateway.md#d1-upgrade-checks).
The [Gateway migration](../apps/gateway/migrations/0009_gateway_analytics.sql)
includes delivery progress and prepared reports. Analytics requires its own
[replay counters](../apps/analytics/migrations/0007_fact_replays.sql) followed
by [prepared reports](../apps/analytics/migrations/0008_prepared_reports.sql).
Stop on a divergent history and preserve previously applied migrations. The
existing report flags remain required. When the last fourteen complete days
contain at least 50,000 request rows or facts in that store, its five-minute
maintenance handler prepares the seven- and fourteen-day views in advance. Each
database makes this choice independently. Small windows continue to read live
records. The [preparation helper](../packages/worker/src/prepared.ts) allows a
new attempt after ten minutes and bounds each payload to 256 KiB. Each store
claims both due periods before reading their shared inputs. The previous-day
check runs once per refresh. A single transaction writes the claimed reports
under the same lease. A concurrent refresh cannot bypass the lease by asking for
the other period. Reads require the current UTC day, matching policy and an age
of at most fifteen minutes. A cold or expired large report stays unavailable
until a successful preparation. A failed refresh preserves a still-valid report
without moving its original expiry. A policy or UTC-day change rejects that
report immediately. The page names the oldest prepared aggregate. Operational
balances, channel snapshots, live eligibility, grants and settlement retain
independent access and timestamps.

Erasure removes the prepared rows in the same transaction as participant
removal. A lease prevents an in-flight writer from restoring an invalidated
value. The operator read audit still gates each read. No private receipt,
payment channel identity or individual user identifier belongs in a prepared
payload. An unavailable report is a monitoring failure. Leave the purchase and
request paths alone.

### Local delivery evidence

- [x] The [shared workload](../tests/lab/gateway-scale.ts) compares 1,000
      operations with one signed channel. In the controlled UTC rollover compare
      400 and 580 completed deliveries with independently reconstructed account
      and completion times. Replaying 64 acknowledgements changes only the retry
      count. Exclude 20 cancellations from successful deliveries but include all
      20 verified approvals in revenue and seller cost. The signed channel
      identifies the buyer used by the operator. Count people from the
      consenting accounts. Keep raw identifiers out of report payloads.
- [x] [Conversion evidence](../tests/analytics-signals.test.ts) requires a
      positive capture with matching reservation and seller approval for the
      admitted call. A BYOK request can precede a managed purchase without
      becoming a managed charge itself. Recomputing a live projection does not
      rewrite a historical report.
- [x] [Lost acknowledgement and replay](../tests/analytics-health.test.ts)
      delivers 20 facts once and measures 20 retries. A missing event group
      yields 50% coverage. Moving timestamps with the same count still yields a
      mismatch. A 3,370-call timestamp tie drains fully and the next sweep finds
      one late call. Migrating a last scan older than the source retention
      window must retain the history warning even without a new scan timestamp.
      The scan at the first retained millisecond stays eligible. One millisecond
      earlier must trigger the warning for either current or legacy progress.
- [x] [Prepared views](../tests/analytics-prepared.test.ts) check both periods,
      operator audit failure, stale and disabled policies, failed refresh,
      erasure during an in-flight write and live small windows. Regression
      checks exposed two integrity reads per store, a new second-period row
      after erasure and a partial update when the second write failed. Require
      one shared read, zero restored rows and unchanged timestamps for both
      periods after a failed refresh. A retry must refresh both timestamps. In
      both periods, enqueue an overdue erasure immediately after preparation.
      Both live and prepared pages must report the backlog on their next read.
- [x] [Local D1 integration](../tests/analytics-pilot.test.ts) and
      [schema checks](../tests/drizzle-migrations.test.ts) apply the generated
      migrations with ephemeral state and no remote account.

The [local Worker test](../tests/analytics-pilot.test.ts) exercises the actual
private RPC, queue and local D1 bindings. Include 50,000 earlier rows in each
store and ten eligible calls from ten accounts yesterday. Assert that both
schedules prepare two reports, each authorized read writes an audit record and
the private page reports agreement. SQLite alone accepted a six-way compound
query that local D1 rejected. Isolating the five lifecycle sources from
inference fixed the missing Gateway summary. Keep this Worker case in the suite.

### Panel acceptance

Render the production page using the private test operator and synthetic
aggregates. At 1,200, 390 and 320 CSS pixels the two cards fit the viewport,
with no overflow inside the section. For one million expected and 999,982
received, expect 99.9982% coverage. A staged count of 999,989 and 999,982
acknowledgements leaves eleven to stage and seven awaiting acknowledgement. Show
342 ignored retries separately. For 529,730,123 approved and settled USDC atomic
units, display a difference of 0.000000 USDC only when independent settlement
evidence exists. Withhold a matching distribution status until the expected
recipient payments are confirmed. Screenshots must use synthetic data.

### Local verification

From the repository root of an isolated checkout, use the temporary homes in
[the test guide](../tests/README.md). Keep the Worker fixtures on loopback. Run
the targeted checks and use the repository suite for integrated validation where
the contribution workflow requires it.

```sh
pnpm typecheck
node --import tsx --test --test-concurrency=1 tests/analytics-*.test.ts tests/sdk-analytics*.test.ts tests/gateway-analytics.test.ts tests/gateway-performance.test.ts tests/drizzle-migrations.test.ts tests/worker-entrypoints.test.ts tests/worker-observability.test.ts
node --import tsx --test tests/lab/analytics-load.test.ts
```

The regression checks must fail on a replay that changes the owner or time, a
missing admitted line, out-of-order progress across retention, an attempted
restore after erasure, an incomplete chain history, or a change to price or
usage at equal monetary total. Reject a reservation that exceeds its channel's
deposit and an unrelated transfer that masks an incorrect escrow payout. Require
consistent results for the same closed UTC day across trend windows. A lost
acknowledgement must drain successfully with the original operation. Evaluate
numeric coverage, agreement and age separately. The ordinary CI workload always
uses the small smoke fixture. The targeted command covers 266 tests on the
reference implementation, including workerd, local D1, statement validation and
managed purchase fixtures. All 266 pass with zero failures, cancellations or
skips. The three larger file-backed volumes pass individually. Keep the
integration suite and live acceptance checks separate from those targeted
totals.

## Synthetic scale

Run the [file-backed load fixture](../tests/lab/analytics-load.test.ts)
sequentially with Node 24.22.1 in an isolated temporary home. The default smoke
size is 3,072. A full ten-million test requires at least 17 GB of available
scratch space. Leave the databases under the test-owned temp root.

```sh
for volume in 100000 1000000 10000000
do
  GYBLOS_ANALYTICS_LOAD="$volume" node --import tsx --test --test-concurrency=1 tests/lab/analytics-load.test.ts || exit 1
done
```

Seed 100 consenting accounts, a completed UTC day, one Playground call per seven
requests and 512 adjacent requests per millisecond. Use both sets of D1
migrations over SQLite files with WAL, normal synchronization, a 16 MiB page
cache per database, a synthetic limiter and an in-process serial queue. Exercise
the actual scheduled handler, queue consumer, SDK validation, batch receiver and
daily activity projection. Assert every expected call was acknowledged, the
stores agree, each participant appears in the activity projection, there are no
residual sends or replays and each body stays within 16 KiB. Time delivery
separately from seeding and report reads. After those direct reads, prepare both
report periods in each store. Hold the report cutoff and logical read time fixed
during the benchmark. Test age, actual scheduling and window rollover separately
in the Worker and preparation fixtures. Time six pairs of private requests,
alternating between seven and fourteen days. Assert the participants' reports
agree and each Analytics read creates an audit row.

Each maintenance pass can expire up to 40,000 raw rows per table. The
[retention test](../tests/analytics-health.test.ts) expires the 34,723 rows that
age out in five minutes at a uniform ten million per day while preserving a
record one millisecond newer. The earlier 32,000-row limit left 2,723 expired
rows after that pass. A burst or missed pass still needs later sweeps.

|      Calls | Batches | Invocations | Delivery ms | Events/s | Invocation p50 / p90 / p95 / p99 ms | Logical database bytes |
| ---------: | ------: | ----------: | ----------: | -------: | ----------------------------------: | ---------------------: |
|    100,000 |   1,563 |          98 |      21,889 |    4,568 |               221 / 299 / 357 / 607 |             84,078,592 |
|  1,000,000 |  15,625 |         977 |     277,945 |    3,597 |               252 / 416 / 530 / 807 |            834,859,008 |
| 10,000,000 | 156,250 |       9,766 |   4,101,413 |    2,438 |             338 / 604 / 774 / 1,601 |          8,353,017,856 |

|      Calls | Direct Gateway ms | Direct Analytics ms | Prepare Gateway ms | Prepare Analytics ms |    Six paired reads ms | Peak process RSS KiB |
| ---------: | ----------------: | ------------------: | -----------------: | -------------------: | ---------------------: | -------------------: |
|    100,000 |               653 |                 231 |                855 |                  205 |  6 / 4 / 7 / 7 / 6 / 7 |              449,488 |
|  1,000,000 |            15,300 |               3,334 |             21,695 |                4,545 | 14 / 4 / 4 / 4 / 5 / 4 |              469,616 |
| 10,000,000 |           187,227 |              34,212 |            242,325 |               54,610 | 24 / 5 / 5 / 4 / 5 / 4 |              381,136 |

Every count and fingerprint matched, with zero missing acknowledgements or
retries and a largest batch of 10,945 bytes. The direct timings are one
seven-day report per store. Each report issues several database queries.
Preparation covers both periods in each store. Paired read timings include the
read audit and live management queries. They exclude transport, rendering, live
provider traffic and browser startup. With ten million events these paired reads
took 4–24 ms. Compare them with the five-second dashboard budget. Direct reads
and preparation can exceed that budget. Confirm background refresh capacity
separately under the target database limits.

As a comparison, independent preparation of the seven- and fourteen-day
integrity summaries on the ten-million fixture took 583,037 ms at the Gateway
and 44,006 ms at Analytics. Shared preparation used 242,325 ms and 54,610 ms
respectively. The automated regression checks one daily integrity read per
store, including simultaneous maintenance attempts. Local timings vary with
concurrent work. These samples do not establish a fixed speedup or a service
level. A 242-second refresh already uses much of a five-minute maintenance
period. Measure the largest individual query and ensure both stores can refresh
within the freshness budget before rollout.

Storage is page count times page size in both files, excluding transient WAL,
sorter and filesystem overhead. These figures characterize a synthetic backlog.
Production needs separate measurements of the Worker, D1 query budgets, limiter,
queue delivery, additional clients and retention. No model, blockchain or
production traffic contributes to these numbers.

Treat the daily rate as a separate capacity decision. A uniform ten million per
day requires at least 156,250 full batch submissions per day, about 109 per
minute, before retries. There are 288 scheduled scans per day. At 1,024 events
per scan, a cron-only deployment falls behind by 9,705,088 events per day at
that rate. Raw retention alone multiplies daily storage by roughly thirty at
steady state before differences in indexes, compaction and ordinary product
traffic. Measure both databases separately and budget the late sweep, cleanup,
erasures and preparation work. If their limits do not fit, partition the data or
move the event history before promising this service level. Do not relax the
minimum account threshold to fit a larger dataset.

## Private paid pilot

The paid pilot uses one seller and one slot. Keep that default for the one-slot
rehearsal. Use the private
[reconciler](../tooling/analytics-reconciliation/verify.ts) to validate an
explicitly supplied evidence bundle on a trusted machine. The tool does not
discover a wallet, open a channel, submit a transaction, read a role directory
or make an inference. Keep signed inputs and private outputs out of Git, chat,
screenshots, shared logs and aggregate telemetry. Use standard input from an
approved evidence exporter. Never pass a secret on the command line.

```sh
pnpm --silent analytics:reconcile
```

This command consumes one UTF-8 JSON document up to 8 MiB. It writes a sanitized
private report on stdout. Invalid evidence and unavailable finality produce a
bounded error and nonzero exit. The offline CLI smoke check pipes two signed
requests or invoice lines per source, verifies the totals, rejects an unknown
option and checks that no private receipt or address appears in the result. Exit
zero means the checks ran. Inspect the monetary and distribution fields before
deciding whether the run passed. An offline run leaves every chain observation
null. A real pilot needs explicit separate authorization for data access, paid
execution and live reads.

### Evidence contract

The [synthetic fixtures](../tests/support/analytics-channel.ts) are executable
examples for all three paths. Obtain identities, rate cards and the expected
census independently from the test plan. The tool can verify consistency with
these pins. It cannot establish the identity behind operator-supplied keys. Use
distinct payer, payee, seller recipient and protocol treasury accounts for this
check. The voucher authorizer is the signing authority recorded for the payer at
channel opening. The seller's receiver authorizer has a different role.

| Field                | Required evidence                                                                                                                                                                                                                                                                                                                                                            |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `through`            | Current UTC midnight in Unix milliseconds. The finance day ends at this instant.                                                                                                                                                                                                                                                                                             |
| `channels`           | One direct channel or one to 32 independent managed channels, at most 2,048 lines in total. Supply complete authorization histories from the zero base.                                                                                                                                                                                                                      |
| `source`, `expected` | `iroh` (direct), `gateway-iroh` (managed native) or `gateway` (managed HTTPS batch) and the independent count of positively charged lines on this channel. Repeated channels, request IDs, gaps and overlapping authorization ranges fail.                                                                                                                                   |
| `pin`                | `channel`, `payer`, `authorizer`, `feePayer`, `payTo`, `owner`, `buyer`, `seller`, `model`, `prices`. Buyer and seller are node IDs. Use the payer's authorizer for the voucher, the designated payee for the opening and the actual seller recipient for distribution.                                                                                                      |
| `prices`             | Decimal `inputAtomicPerMtok`, `outputAtomicPerMtok` and optional `cachedInputAtomicPerMtok`. Supply the quoted gross price for direct inference and the merchant's seller price before the protocol fee and retail markup for the Gateway.                                                                                                                                   |
| `voucher`            | Latest signed `channelId`, `maxClaimableAmount`, `expiresAt` and `signature`. Independently verify the authorizer and the channel's final cumulative approval with the existing x402 message format.                                                                                                                                                                         |
| Direct `items`       | Signed seller and buyer halves of each contiguous `receipt/v2` or split `receipt/v3`. Check both signatures, linked digest, parties, model, quote, network, mint, applicable fee, outcome, observed tokens and output byte count. Reject missing observations, disagreement and concurrency above the declared limit.                                                        |
| Managed Iroh `items` | One object per request with `receipt` (same signed pair as direct), `link` from the buyer and `capture`. Rebuild the gross offer from the seller rates before verifying the receipt.                                                                                                                                                                                         |
| Merchant `items`     | One object per batch with `manifest`, `invoice` and `captures`. Validate the Gateway batch request and charge list, limits and cumulative bill. An x402 voucher binds a channel and an amount. It cannot authenticate each line as a bilateral usage receipt.                                                                                                                |
| Each managed capture | `id`, `batch`, `seller`, `model`, `inputRate`, `outputRate`, optional `cachedInputRate`, `input`, `output`, optional `cachedInputTokens`, `cost`, `approved`, `cumulative`, `deposit`, `resolved` from the authorized export. Use integer USD micros for cost, decimal atomic strings for rates and channel fields and Unix milliseconds for resolution. Exclude identities. |

For a separate native concurrency check supply `maxInFlight` on the channel,
from 1 to 500 and within the independently confirmed seller and model limits.
Omission means one. Merchant invoices do not accept this option. Count
overlapping seller executions independently of monetary ordering. Keep the
single-model price pin for this pilot. A channel with several model tariffs
needs independent per-request price evidence before it can be audited with this
tool.

With several slots, verify the [split intervals](adr/0112-split-receipts.md) on
both signatures. Subtract the signed gaps, merge the remaining ranges from all
requests, and require complete, disjoint coverage from zero to the voucher. For
example, one request owns (0,35] and (105,140]. The other owns (35,105]. At 70
settled, credit 35 to each. At 121, the first has 51 and the second 70. A gap
with no matching charge fails. Missing receipt history cannot justify an
estimated allocation. Upgrade every reader and collector before concurrent
nodes. Until capability is advertised, keep the newer receipts pending.

Cached input is a subset of input. Distinguish a missing observation from zero
even at full price. With a native receipt match the signed subset exactly,
including absence. A missing cache tariff uses ordinary input pricing. An
explicit zero prices only those reads at zero. Recompute gross authorization and
retail cost independently. A merchant invoice authenticates the batch amount
through the accepted billing path. Its per-line token counts remain operator
evidence.

Direct reports map each result to the one-based input ordinal, show tokens,
buyer-observed time to first token and total duration, and calculate nearest
rank p50, p90 and p95 over measured samples. The private check compares seller
execution intervals independently. Payment blocks within a task do not turn into
separate customer calls. Recounted usage must agree with the exact price.
Declared usage can be capped and requires the buyer's signed agreement. Keep
actual caps and exceptional completions under manual review. The transport is an
operator-supplied label. The receipt alone cannot attest which transport was
used. Direct traffic contributes neither a Gateway account nor a credit charge.
Check [network receipt ingestion](receipts.md#what-leaves-your-machine)
separately. Release builds upload signed receipts automatically on supported
networks. Gateway Analytics consent and the observations setting do not control
that upload.

For managed Iroh, `batch` must be null. Capture only the buyer reservation
fields `managedRequestId`, `requestId`, `executionDigest` and `sellerNodeId` in
the authorized private exporter while the association still exists. Require the
Gateway capture ID to equal `managedRequestId`. Match all other fields against
the seller-signed request, including the execution digest. Validate rate cards,
approval, cumulative amount, both token counts, cost and deposit. The
reservation mapping is a trusted input and is not itself a seller signature. The
existing buyer does not guarantee that this transient link survives completion.
The checker does not enable collection. If the link or signed pair is missing,
leave this path unverified. Never guess the association from timing, amount,
model, wallet or a shared buyer node.

In merchant mode, compare the invoice against each captured approval and
recalculate the expected retail charge and wholesale amount. All lines must
identify the same deposit. The initial watermark plus the sum of maximum charges
must fit that deposit before the seller accepts the batch. Two lines with a
ceiling of 99 each cannot reserve 198 against a deposit of 180, even if the
final charges total only 146. A batch watermark covers that batch as a whole.
Reject a partial batch allocation instead of inventing which user was settled
first. Retain zero-charge lines in the manifest and verified invoice, including
their reservation ceilings, and omit them from the positive capture list. Reject
a missing positive line, an extra capture or a repeated ID. Investigate
non-dispatch and other zero outcomes separately. Never treat a bundle of paid
successes as the denominator for availability.

### Finalized settlement and distribution

The explicit `--finalized` option enables the repository's read-only Solana
client against the pinned mainnet endpoint and checks the genesis hash. It
discloses the channel and transaction references to that provider. The local
suites inject an RPC double. They perform no live lookup.

1. Read the channel signature list, require a bounded, stable history and decode
   successful finalized transactions for the approved program. Limit the history
   to 256 signatures. Require both reads to agree on ordering, signatures, slots
   and failure flags. Distinguish a seal at the previous watermark from a seal
   declaring an unreadable new voucher. Match the opening, mint, payer,
   authorizer, fee payer and protocol split. Process top-ups and settlement in
   order. An absent opening, unrecognized transaction, absent account with no
   closure proof or inconsistent watermark prevents a confirmed result. When the
   account still exists in distributed state, its payout watermark must equal
   the settled amount. For a missing account require a distribution and either a
   later reclaim or a drop to zero lamports on the channel account in the
   distribution transaction.
2. Count each increase once. For two approvals of 70 and 70 the cumulative
   watermarks are 70 and 140. Total approved is 140. With a finalized watermark
   of 70 the first direct request has 70 covered and the second has zero. The
   pending amount is 70. Without an independent chain reading all three chain
   observations are unknown.
3. Distinguish gross USDC settled from actual seller and protocol transfers,
   escrow movements, refunds and integer-rounding residue. For each distribution
   make one extra finalized transaction read with the raw instruction encoding.
   Require the same signature, slot, program, channel, instruction index and
   instruction bytes in both encodings. The
   [escrow reader](../tooling/analytics-reconciliation/release.ts) passes only
   instructions nested under that distribution to the shared x402 receipt
   reader. Require the escrow to close. Attribute transfers from its USDC
   account to the expected token accounts. Ignore unrelated credits to the same
   owner, even in the same transaction. Incomplete evidence is inconclusive. A
   distribution mismatch demands reconciliation even when gross settlement
   equals approved usage. A deposit is collateral. A refund returns unused
   collateral to the channel payer. Neither is a customer top-up.
4. Require the expected signed use, a verified positive increment, complete
   coverage, matching final distribution and no pending difference before
   declaring a paid run complete. A chain provider remains a trusted source for
   finality. The report is time-bound operational evidence. It grants no
   permission to retry a payment or clear a journal.

## Reconcile the closed day

The optional `--finalized --statement` mode emits only the private Gateway
statement for captures resolved during the previous complete day. Validate each
supplied channel history, then compute payout agreement only across channels
with captures in that day. Keep the reconciliation check on the same UTC date
when an operator changes the margin period between seven and fourteen days. A
discrepancy nine days ago can withhold a fourteen-day margin without hiding a
valid distribution yesterday. An unmatched approval yesterday must still block a
match. The statement requires at least ten captured lines and never emits direct
pilot evidence. Only the Gateway can count distinct customer accounts. It
independently enforces the ten-account minimum **before** consulting the
optional read-only `SETTLEMENT_AUDITS` binding. The deployment owner must
provision a private reader exposing `get(key)` and a separately trusted
statement producer. Use the key `settlement/<through>` with the UTC cutoff in
milliseconds. No publisher, remote namespace or credentials are configured by
this change. A missing or slow reader (over 500 ms) leaves the independent
credit totals available without a verified settlement.

The statement carries the computation time `asOf`, `through`, `requests`,
`approvedAtomic`, `capturedMicros`, `settledAtomic`, `distributed`, `mismatch`
and a SHA-256 `fingerprint` over the ordered capture tuples. The privileged
producer and reader must be trusted. The fingerprint binds the two datasets and
provides no writer authentication. Never write a hand-estimated total. The
[Gateway verifier](../apps/gateway/src/edge/settlement.ts) checks the
independent ledger, exact capture set, same day, safe integer bounds, one-hour
freshness, approved amount and retail total. It also checks the request's owner,
key, model alias, start time, token totals and limits against the managed call
and binds the original rates, cache observation and transport evidence to the
exact capture set. A matched zero ledger entry with zero cost and zero approved
amount remains an operational request. Only a positive capture with a matching
positive approval counts toward a paid cohort or its ten-account threshold.
[One-sided amounts](../tests/analytics-economy.test.ts) in either direction flag
a mismatch and stay out of paid totals. Keep a previously unmeasured cache read
unknown. Rebuilding the same amount with a different observed count or tariff
must change the fingerprint. Malformed, incomplete, expired, future or
unavailable evidence never supplies a zero difference. No fingerprint is
returned to the dashboard.

Use posted credits, confirmed captures, available credit and unresolved holds in
USD micros. Independently compare incremental channel approvals minus confirmed
settlement in USDC atomic units. A retail spread can be intentional. Keep
promotional grants and BYOK out of this paid channel population.
`CHANNEL_SNAPSHOT` only measures capital locked in the configured statement.
Never infer a payment from a snapshot, HTTP status, attempted checkout, hold or
public receipt count.

### Acceptance matrix

| State                     | Evidence and expected result                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [x] Concurrent requests   | [Native intervals](../tests/analytics-interleaved.test.ts) verify one-slot rejection, negotiated overlap, coverage and partial settlement. [Cache pricing](../tests/analytics-cache-reconciliation.test.ts) verifies counts at equal or discounted rates. [Shared accounts](../tests/lab/gateway-scale.ts) compare delivered events, cancelled requests and signed charges.                              |
| [x] Private evidence      | [Reconciliation cases](../tests/analytics-reconciliation.test.ts) exercise paired and missing signatures, altered usage, mismatched pins, repeated lines, overlapping executions, finality failure, partial settlement, wrong payee and payout diversion.                                                                                                                                                |
| [x] Channel distribution  | [Escrow fixtures](../tests/support/analytics-distribution.ts) use the public distribution builder. Verify the same ordered accounts and payload in both RPC encodings. Exercise a redirected transfer followed by an independent credit. Require a mismatch, reject evidence for a different instruction, and accept verified immediate closure or a retained account with the correct payout watermark. |
| [x] Private command       | [Command checks](../tests/analytics-reconcile-command.test.ts) exercise size, redaction, default offline behavior, pinned genesis, finalized reads and restricted statement output.                                                                                                                                                                                                                      |
| [x] Operator evidence     | [Settlement cases](../tests/analytics-settlement.test.ts) cover the ten-account boundary, broken captures, data drift at equal volume, invalid or stale evidence, pending settlement and distribution mismatches.                                                                                                                                                                                        |
| [ ] Deployment            | Approve the D1 migrations, private queue, reader policy, trusted statement producer, billing policy and resource limits independently.                                                                                                                                                                                                                                                                   |
| [ ] Paid pilot acceptance | Collect a full authorized run and independently validated final transfers. A synthetic fixture, successful signature check or approved invoice alone cannot satisfy this row.                                                                                                                                                                                                                            |
