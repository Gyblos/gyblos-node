# Shared buyer and paid inference lab

Use this procedure for [G01–G04](channel-acceptance.md#managed-gateway) and the
serial paid comparison. All exercises use loopback and disposable test money.
Never point the lab at a funded wallet, a public RPC, a real customer database,
a production model or a hosted provider.

## Requirements

Use the pinned Node and pnpm versions and install the locked dependencies.
Follow the [validator prerequisites](channel-concurrency-lab.md) for Agave
3.1.13 and the legacy SPL Token program. Have the local Qwen3-0.6B snapshot with
its pinned tokenizer, an offline CPU build of vLLM 0.35.0 and Chromium. Use a
port dedicated to this run. Run the validator tests sequentially.

Start the engine in a separate temporary environment. Bind only to loopback.
With Docker publish only to loopback on the host, mount just the model directory
read-only and keep symlink targets inside the mount. Set the container host to
its internal interface. Allocate 1 GiB shared memory. Use the same served model
name, thinking disabled on requests, model revision and token files for every
measurement.

```sh
export HF_HUB_OFFLINE=1 VLLM_NO_USAGE_STATS=1
export VLLM_CPU_KVCACHE_SPACE=1 VLLM_CPU_OMP_THREADS_BIND=nobind
export OMP_NUM_THREADS=3 MKL_NUM_THREADS=3
vllm serve "$QWEN3_SNAPSHOT" --served-model-name Qwen3-0.6B gyblos-cache-lab \
  --host 127.0.0.1 --port 18497 --dtype float32 --max-model-len 2048 \
  --max-num-seqs 2 --enforce-eager --enable-prefix-caching \
  --enable-prompt-tokens-details --disable-log-requests --disable-uvicorn-access-log
```

Set `GYBLOS_LAB_TOKEN` to the absolute path to the SPL Token program,
`GYBLOS_LAB_QWEN3_TOKENIZER` to the snapshot directory, `GYBLOS_LAB_VLLM_PORT`
to the loopback port and `CHROME_BIN` to the Chromium executable. Ensure the
validator and Node are on `PATH`. Run the following from the checkout, with the
environment isolated. Each test owns its validator and ledger. Close the
dedicated engine after the run.

```sh
(
  set -eu
  root=$(mktemp -d)
  trap 'node -e "require(\"node:fs\").rmSync(process.argv[1],{recursive:true,force:true})" "$root"' EXIT
  lab_test() {
    env -i PATH="$PATH" HOME="$root" TMPDIR="$root" \
      GYBLOS_HOME="$root/user" GYBLOS_LAB_HOME="$root/lab" \
      GYBLOS_LAB_TOKEN="$GYBLOS_LAB_TOKEN" CHROME_BIN="$CHROME_BIN" \
      GYBLOS_LAB_QWEN3_TOKENIZER="$GYBLOS_LAB_QWEN3_TOKENIZER" \
      GYBLOS_LAB_VLLM_PORT="$GYBLOS_LAB_VLLM_PORT" \
      GYBLOS_LAB_GATEWAY_ACCESS="${GYBLOS_LAB_GATEWAY_ACCESS:-open}" \
      GYBLOS_LAB_GATEWAY_BROWSER="${GYBLOS_LAB_GATEWAY_BROWSER:-0}" \
      GYBLOS_LAB_GATEWAY_READERS="${GYBLOS_LAB_GATEWAY_READERS:-0}" \
      GYBLOS_LAB_BETA21_CLI="${GYBLOS_LAB_BETA21_CLI:-}" \
      GYBLOS_LAB_CANDIDATE_CLI="${GYBLOS_LAB_CANDIDATE_CLI:-}" \
      GYBLOS_LAB_BETA21_DESKTOP="${GYBLOS_LAB_BETA21_DESKTOP:-}" \
      GYBLOS_LAB_CANDIDATE_DESKTOP="${GYBLOS_LAB_CANDIDATE_DESKTOP:-}" \
      GYBLOS_LAB_PAID_PROFILE="${GYBLOS_LAB_PAID_PROFILE:-whole}" \
      node --import tsx --test --test-concurrency=1 "$@"
  }
  lab_test tests/gateway-channel-acceptance.test.ts tests/gateway-channel-routing.test.ts \
    tests/buyer-managed-receipt.test.ts tests/gateway-native-recheck.test.ts \
    tests/buyer-managed-release.test.ts tests/gateway-native-release.test.ts \
    tests/batch-window-release.test.ts tests/batch-window-cut.test.ts \
    tests/gateway-native-bridge.test.ts tests/gateway-cache-activity.test.ts
  pnpm gateway:build
  lab_test tests/lab/gateway-cache-view.ts
  lab_test tests/lab/gateway-workerd.ts
  lab_test tests/lab/gateway-credits-local.ts
  GYBLOS_LAB_GATEWAY_ACCESS=invited lab_test tests/lab/gateway-credits-local.ts
  GYBLOS_LAB_GATEWAY_BROWSER=1 lab_test tests/lab/gateway-credits-local.ts
  GYBLOS_LAB_GATEWAY_ACCESS=invited GYBLOS_LAB_GATEWAY_BROWSER=1 lab_test tests/lab/gateway-credits-local.ts
  lab_test tests/lab/gateway-engine-transports.ts
  lab_test tests/lab/cache-policy-local.ts
  lab_test tests/lab/managed-channel-local.ts
  lab_test tests/lab/gateway-managed-workerd.ts
  lab_test tests/lab/multiplychain-recovery.test.ts
  lab_test tests/lab/gyblos-benchmark-29.test.ts tests/lab/gyblos-benchmark-receipts.test.ts
  GYBLOS_LAB_PAID_PROFILE=whole lab_test tests/lab/multiplychain-local.ts
  GYBLOS_LAB_PAID_PROFILE=sequential lab_test tests/lab/multiplychain-local.ts
  GYBLOS_LAB_PAID_PROFILE=window lab_test tests/lab/multiplychain-local.ts
)
```

## Test two private free buyers

Use this smaller exercise independently of the funded lab. Build the console and
have the pinned `qwen3:0.6b` weights in the local Ollama cache. Set
`OLLAMA_MODELS` to its absolute models directory. Leave loopback port 18570
free. The test checks the manifest and layers and starts its own offline Ollama
process per case with one or two slots. It needs native Iroh. Two operator
logins bind distinct profiles using a local authentication Worker and a
simulated GitHub issuer. The bridge uses a test adapter to connect the two
loopback buyers to the seller. Discovery, identity lookup and D1 data stay
local. No RPC, wallet or provider key is required.

```sh
pnpm gateway:build
(
  set -eu
  root=$(mktemp -d)
  trap 'node -e "require(\"node:fs\").rmSync(process.argv[1],{recursive:true,force:true})" "$root"' EXIT
  env -i PATH="$PATH" HOME="$root" TMPDIR="$root" \
    GYBLOS_HOME="$root/user" GYBLOS_LAB_HOME="$root/lab" \
    OLLAMA_MODELS="${OLLAMA_MODELS:?Set the absolute Ollama models directory}" \
    node --import tsx --test --test-concurrency=1 \
      tests/lab/gateway-workerd-pool.ts tests/lab/gateway-ollama-pool.ts
)
```

- The [test client](../tests/lab/gateway-workerd-client.ts) registers each
  temporary key for revocation as soon as it is issued. Interrupt a trial with
  two keys and reject the second login during setup of another trial. Check that
  each issued trial key returns 401, while a key from before both trials still
  lists models. Use the simulated invitations only. The lab cannot authorize a
  session on a deployed console.
- Use the [controlled streams](../tests/lab/gateway-workerd-pool.ts) to hold the
  second response open. Verify separate host sockets, two keys under one
  invitation and two distinct invitees. Reject overflow, keep the catalog
  available and replace the cancelled request before the survivor finishes.
  Require one finalized timing per admitted request. Verify a comment-only
  stream leaves the first output unset. Distinguish the account's 429 without an
  ID or row from the pool's 429 with a matching error row. Exercise a TCP reset
  before headers and a client that closes before the first write.
- Use [Ollama over Iroh](../tests/lab/gateway-ollama-pool.ts) with the seller
  and engine set to matching limits. For one slot, repeat with `failover` set to
  `safe` and `never`. Check that separate buyers handle the two calls and that
  the second buyer itself returns 429. Expect `limit_reached` at the Gateway
  with an Activity error for the second key. Require a single active generation
  until cancellation and a successful replacement on the second key. For two
  slots, check overlapping generations. Confirm that exactly one engine signal
  aborts, that the peer finishes and that a new call succeeds. Compare measured
  input, cache reads and output against each terminal SSE result and Activity
  row. Check per-key totals, empty financial tables and HTTP 401 after
  revocation. A cancelled call may still count against the seller's daily free
  token budget. The check covers customer spending and does not measure the
  operator's cost. Vary the generated text. An engine can stop a repeated-token
  workload before it emits a terminal usage frame.

## What proves a shared purchase

The local D1 interface uses SQLite with the application migrations. Two
synthetic accounts submit four keys against two affordable reservations. Require
two 200s and two 402s, simultaneous active generations, distinct IDs, 401 for
each revoked key and no overdraw. Compare the per-key Activity events, hold and
capture rows against the original approved usage and the seller channel. Keep
the amount reserved after dropping a completed reply. Restart the delegated HTTP
endpoint and reopen its private ledger. The channel remains live. Concurrent and
repeated recovery must fetch one approval, post once and never repeat the
generation. An unavailable proof remains held. See
[ADR 0107](adr/0107-managed-approval-recovery.md).

Check both wallets on the validator through the channel close and buyer
reconciliation. The shared run requires one channel, two overlapping streams,
three generations and three approvals including the dropped response. Require no
reservations left and a refund equal to the one million test units less the
cumulative approval. Settlement can vary with output. Keep counts and amounts
separate from direct, free and BYOK usage.

In the paid-channel exercise the Worker, bridge handler, delegated HTTP API,
concurrent pool, native Iroh transport and engine execute locally. The paid
exercise connects the Worker and host in memory. The lab supplies synthetic
credit, a pinned offer, a controlled clock for eligibility, a short four-token
checkpoint and local test identities. Free and BYOK upstreams are controlled.
The browser check uses deterministic approved usage. Expect an unknown cache
count to show a dash, zero to show zero and six reads out of ten inputs to show
60%. Across those three requests only twenty measured inputs belong in the
denominator. Do not infer a Cloudflare deployment, remote GitHub login or
support for a production load from these checks.

### Invited Worker

Build the Gateway with `pnpm gateway:build` and run the
[invited Worker](../tests/lab/gateway-managed-workerd.ts) with the isolated
environment above. This complements the handler test. The bundle runs under
workerd with a local Durable Object WebSocket, D1 migrations, a local GitHub
issuer, a pinned native buyer, Iroh, CPU vLLM and a disposable Solana validator.
The two invited accounts use synthetic ledger entries. Keep public signup,
checkout, Stripe and external network providers disabled. The BYOK service is a
local test double.

1. Require an empty balance to refuse the first call before generation. Two
   separate keys then submit the same operation name with different input
   counts. Pause both generations, inspect each hold and require two distinct
   request IDs and different channel charges.
2. Start reading the first completed response while its sibling is pending.
   Verify both arrival orders preserve account ownership. Compare token usage,
   cache coverage, the Activity charge and the approved channel amount by
   request. Only the owner can use the BYOK connection. Confirm the single BYOK
   call leaves both credit balances intact.
3. Revoke the first key. Restart the delegated HTTP endpoint and reopen its
   private key ledger with the channel still active. Replay the second key's
   operation. Expect the original reference and no new generation. Repeat the
   longer prefix with `cache_usage_v1`. Require a positive read count equal to
   vLLM's report and bounded by total input. Restart again and submit one more
   operation on the same channel.
4. Exercise two tariffs on separate deposits. Both set input and output to
   8,000,000 atomic units per million tokens. Without a read rate, reporting
   follows off, off, on, off. All four calls pay the ordinary rate. With a read
   rate of 2,000,000, every call reports cache usage, including measured zero.
   Compare the warm request to ordinary pricing at the same lengths. Both the
   Gateway capture and the channel approval must decrease.
5. Read all four approvals by request ID. Compare the original response, the
   owner's Activity row, the D1 capture and the approved amount. Check the
   [signed receipts](../tests/lab/managed-channel-receipts.ts) independently. At
   execution binding, record the managed request ID, execution ID and execution
   digest in test memory. Use this mapping to check the two on-disk receipt
   stores. Verify signatures, identities, digest, signed rates, token counts and
   amounts. For each ID, match the recovered cumulative amount and deposit to
   D1. Check the cumulative amount against the signed upper bound and the
   deposit against the initial channel terms. Swapping the first two Activity
   references or changing either value by one unit must fail. The union of the
   approved intervals must cover exactly the cumulative amount, starting at zero
   with no overlaps or holes. Revoke the second key.
6. Require four generations, four captures, four approvals, four matching
   receipt pairs, zero holds and one settlement. Reconcile the seller total and
   buyer balance on the validator. Each deposit must return exactly 1,000,000
   minus the approved total. Recompute from observed lengths on each run as the
   engine may stop early.

### Packaged readers on the managed channel

Use macOS arm64, the
[verified packages](network-compatibility.md#packaged-cli-readers) and the
temporary directories described above. Also verify both application signatures
according to the Desktop reader instructions. Run these commands inside the
isolated subshell above after defining `lab_test`. Set the package paths to
absolute paths outside any working profile. Pair beta 21 first with published
beta 22 and then with the local candidate.

```sh
export GYBLOS_LAB_BETA21_CLI="$BETA21"
export GYBLOS_LAB_BETA21_DESKTOP="$PREVIOUS_APP"
export GYBLOS_LAB_CANDIDATE_CLI="$CANDIDATE"
export GYBLOS_LAB_CANDIDATE_DESKTOP="$CANDIDATE_APP"
GYBLOS_LAB_GATEWAY_READERS=1 lab_test tests/lab/gateway-managed-workerd.ts
```

Expect five passing cases, including two whose names start with `packaged`. For
a repeat limited to those two, add `--test-name-pattern='^packaged'` before the
file. The two additional cases use sequential `session/6`. The single native
slot omits the capacity header. The concurrent cases use `session/7` with two
slots. Do not ask an older client to resume a windowed session.

The [reader check](../tests/lab/managed-channel-packaged.ts) runs after all four
signed approvals and before settlement. Each CLI reads its own isolated copy
with networking denied. Require one open channel, the approved total and the
precise refundable remainder. In each direction, launch both packaged Desktop
buyer utilities under the Electron test host. Require the new channel limit to
persist and a lower deposit to be refused. After settlement, wait for the buyer
pool to stop. The first closed listing records when the buyer saw the closure.
Require its `closedAt` to match the observation time before taking the final
copy. Require both CLI versions to show the same closed channel, that timestamp,
the original deposit, the signed amount and the exact refund. Both Desktop
readers must now allow the lower deposit. Compare the pool digest before and
after each copy and on the original. Only the local Gateway and seller execute
the synthetic transactions. Keep the
[live seller check](network-compatibility-cache.md#rollout) separate.

### Two-seller preproduction rehearsal

Use the [operator test](../tests/lab/managed-channel-rehearsal.ts) on macOS
arm64. The databases, credentials, two one-slot sellers and their payment
channels belong to the test. Preserve the real installation and its signup,
credit, pricing, checkout and Stripe settings.

1. Verify the authorized operator with GitHub CLI. Pass only the numeric account
   ID to the local fixture. Keep that ID out of arguments, evidence and logs.
   The test issuer uses a synthetic login for the same account number. It
   exercises the built console and Better Auth in an isolated browser. It does
   not authenticate a new hosted OAuth session. Do not copy session cookies,
   OAuth credentials or existing API keys.
2. Check the operator's designated public catalogs and presence separately as
   described in the [rollout guide](network-compatibility-cache.md#rollout).
   Require the pinned owner, node and selection and compare both public prices.
   Skip priced requests on those nodes. Run two local Qwen3 0.6B replicas with
   different aliases and fresh identities. The Ollama manifest and layers must
   match the pinned Q4_K_M lineage. vLLM uses the CPU snapshot above. The lab
   sets synthetic prices. No commercial provider is involved.
3. Follow the [packaged reader setup](#packaged-readers-on-the-managed-channel)
   and build the console. Supply the published beta 21 CLI and app as the
   previous versions. Run once with published beta 22, then with local candidate
   artifacts. The Desktop reader checks exact manifests. Package the local
   candidate with `GYBLOS_RELEASE_VERSION=0.1.0-beta.22`. Keep that build
   separate from the downloaded archive and never distribute it.
4. Use the isolated subshell above and the absolute paths below. Reserve
   single-user loopback ports 18570 for Ollama and 18858–18860 and 28858–28860
   for validator startup, RPC and WebSocket. The two validators also need
   disjoint dynamic, gossip and faucet ports. Test the
   [busy-port cases](../tests/lab/channel-validator-busy.ts) before starting
   either one. Set `OLLAMA_MODELS` to the pinned source model directory. The
   test copies just the verified files. Start vLLM separately. Use a standalone
   Node process so the test can read standard input.

```sh
lab_test tests/lab/channel-validator-busy.ts tests/lab/channel-validator-cleanup.test.ts
gh api --hostname github.com user --jq '.id' | env -i \
  PATH="$PATH" HOME="$root" TMPDIR="$root" COPYFILE_DISABLE=1 \
  GYBLOS_HOME="$root/user" GYBLOS_LAB_HOME="$root/lab" \
  GYBLOS_LAB_TOKEN="$GYBLOS_LAB_TOKEN" CHROME_BIN="$CHROME_BIN" \
  OLLAMA_MODELS="$OLLAMA_MODELS" GYBLOS_LAB_GATEWAY_READERS=1 \
  GYBLOS_LAB_QWEN3_TOKENIZER="$GYBLOS_LAB_QWEN3_TOKENIZER" \
  GYBLOS_LAB_VLLM_PORT="$GYBLOS_LAB_VLLM_PORT" \
  GYBLOS_LAB_BETA21_CLI="$GYBLOS_LAB_BETA21_CLI" \
  GYBLOS_LAB_BETA21_DESKTOP="$GYBLOS_LAB_BETA21_DESKTOP" \
  GYBLOS_LAB_CANDIDATE_CLI="$GYBLOS_LAB_CANDIDATE_CLI" \
  GYBLOS_LAB_CANDIDATE_DESKTOP="$GYBLOS_LAB_CANDIDATE_DESKTOP" \
  node --import tsx tests/lab/managed-channel-rehearsal.ts
```

Expect two cases per pairing. In the first case, only Ollama discounts cache
reads. In the second, only vLLM does. Every case starts with a new workerd
instance, local D1, one invited account and one ten-request key. External
providers are disabled. Require 402 and zero generations before inserting the
single 100,000,000 micro-USD test credit into the disposable ledger. The top-up
methods must stay empty. The local validator fixture uses mainnet-shaped terms
to exercise the native policy, checks the actual local genesis and keeps all
transactions on loopback. Each seller has a separate ledger, a buyer funded with
2,000,000 test units and one deposit of 1,000,000.

| Pass      | Response | Required observation                                                                                                                                                                   |
| --------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Original  | JSON     | One channel per seller. Omit unnegotiated reads. Preserve reported zero.                                                                                                               |
| Metered   | Stream   | Enable reporting at the ordinary price. Compare a positive read on both engines with terminal usage.                                                                                   |
| Recovered | JSON     | Reopen the buyer pool, key store, seller journal and Iroh listener. Require the same seller, deposit and channel. A replay returns 409 and the original ID without another generation. |
| Rollback  | Stream   | Turn reporting off where optional. Keep the discounted counts and price.                                                                                                               |

Alternate sellers on every pass. Require four generations per seller. Use actual
token counts, including variable output. The fixture rates are eight units per
input or output token and two per discounted input token. Compute
`net = 8 × (input + output) − 6 × discounted reads`. Round up
`net × 10000 / 9450` for the retail debit and `net × 104 / 100` for the channel
approval independently on each line. Full-rate cached tokens are already in the
input total. Do not subtract them or add them again.

Check the [rendered details](../tests/lab/managed-channel-console.ts) and
per-key denominators. Preserve execution IDs and digests in private lab memory
while calls are reserved. Check one ordered hold and capture per success in
[the ledger](../tests/lab/managed-channel-audit.ts). Reject swapped references.
Restart the delegated buyer before reading all approvals back. Check both
receipt signatures and the entire cumulative range. Use the packaged readers
before and after settlement as above. Require the original channel and no
remaining holds. Revoke the key and check 401, then compare the ledger again.
Check [early return and error cleanup](../tests/lab/gateway-public-browser.ts)
separately. Both cases must revoke the key, confirm 401 and remove the dedicated
browser profile after browser shutdown, before the outer temporary directory is
removed.

Keep only aggregate evidence. The operation-to-execution map belongs to the test
process. A complete process loss, end-user Desktop UI, provider invoices and the
[priced production check](network-compatibility-cache.md#rollout) require
separate evidence. Stop on a mismatch. Do not reset journals to retry.

## Verify a cancelled native request

Also run the [timeout recovery test](../tests/buyer-managed-timeout.test.ts).
Keep HTTP connected while a seller times out before a billable prefix. Verify
the authenticated release on the original open channel and check the immutable
expiry, request ID and digest. Restart the delegated buyer and race two sweeps
before a third lookup. Expect one release and no replay of inference. An
unrelated digest or a different expiry must leave the hold pending. A verified
zero-charge result does not establish whether the engine saw the input.

Use the [buyer ledger tests](../tests/buyer-managed-release.test.ts) and the
[loopback recovery tests](../tests/gateway-native-release.test.ts) with the
existing channel [release tests](../tests/batch-window-release.test.ts). The
loopback test supplies the channel callback after cancellation. It checks the
private buyer, connector and Worker contract independently of settlement.

1. Reserve a managed request, bind its execution and cut the connector from its
   buyer. A customer cancellation no longer reaches the buyer. Keep the Worker
   hold and seller review until recovery. Cancellation by itself proves nothing
   about the amount owed.
2. Require the buyer's authoritative `releaseUnsent(ref)` for that cancelled
   operation. Match the delegated key, seller, internal request ID, execution
   digest and maximum against the live reservation. Commit the zero and its
   private evidence in the same ledger write. Bare callbacks and releases that
   could allow another attempt produce no such evidence.
3. Restart the buyer with the same dedicated ledger. The active delegated key
   can query the original request through the receipt-only GET. The buyer checks
   the stored digest of the Worker ID, seller, model, original requested ceiling
   and all rates. An omitted cache rate differs from an explicit zero. For a
   verified release only, the internal 422 JSON contains exactly `lineId`,
   `seller`, `model`, `prices`, `maxAtomic` and
   `error: { gyblos_uncharged: true }`. The connector checks the response
   headers and body. The Worker checks the same body against the stored
   purchase. A status alone, an ordinary error, missing evidence, a 503 or any
   mismatch leaves the hold in review.
4. Advance the test row to recovery eligibility. Concurrent sweeps must release
   the hold exactly once without a capture or a second generation. Replay the
   original idempotency key and require 409 with the first request ID. Preserve
   the cancelled delivery in Activity. A signed prefix or an uncertain channel
   still requires its own evidence.

Use one dedicated private ledger per native seller and one Gateway database
across all its aliases. The buyer retains up to 128 approvals and 128 releases
independently. Admission adds open holds to the larger of the capture and
release counts since the oldest open hold, in ledger sequence order. At 128,
pause new work for that seller until enough holds resolve. With no open hold,
prior completions consume no admission capacity. Never discard an outstanding
proof to admit more traffic.

Older ledgers without `managedReleases` still load. Ordinary delegated keys keep
their original format. Upgrade the dedicated buyer, connector and Worker
together. Drain and reconcile before changing versions. Older strict readers
cannot open a ledger containing the optional release collection. A crash before
the atomic write, a missing ledger or a revoked key can still require manual
reconciliation.

## Compare the five offers

Start the engine with both aliases as shown above. Run
[the five-offer comparison](../tests/lab/cache-policy-local.ts) on a separate
validator from the managed channel. Compare the reported read subset, output
length and approved amount for omitted, equal, discounted and zero read rates.
The fifth offer is free. Compare the meter against the terminal observation even
when the price cannot change. Recompute the total, return the remainder and
verify all balances. For an Ollama comparison, follow the
[local engine prerequisites](network-compatibility-cache.md#reproduce-the-local-proof)
with a separate temporary home. Omit `GYBLOS_LAB_VLLM_PORT` and set
`GYBLOS_LAB_OLLAMA=1` with the isolated model store in `OLLAMA_MODELS`. Always
stop and await the dedicated engines before removing their data.

The [shared credit exercise](../tests/lab/gateway-credits-local.ts) uses the
same vLLM alias with two test identities, synthetic grants and a real Iroh
buyer. Run the same workload with open access and again with invited web
accounts. The private run selects each invitee’s workspace by numeric ID. Build
the console first. The local bundle runs in workerd with disposable D1 and a
Durable Object WebSocket. The OAuth exchange and credit issuer are local
fixtures. No funded channel is required. Check that all free generations leave
both balances unchanged and that each signed promotional charge changes the
correct account by exactly its measured cost. Require seven Chat Completions
calls, one Messages call and one Responses call. The last two use a zero-price
model. Compare each terminal token count with the engine and each key's
aggregate after all nine successful calls. Including the two HTTP 402 refusals,
expect eleven Activity rows, six on the first key and five on the second. The
public run repeats with only a promotional seller and two generations. Include
the two refusals again for four rows in total. Both users must see no
promotional model until they confirm their own claim. Simultaneously preview
both offers, require HTTP 402 for each premature chat, and check for zero
grants, reservations and forwarded chats. Compare every response ID with its
Activity row, including the refusals. Match the final cost to the correct grant
even when the two users submit different input lengths.

Use an ephemeral seller identity before creating the local issuer. Only the
temporary Wrangler bundle substitutes the resulting campaign digest for the
pinned production digest. Require exactly one match. The claim, reservation and
report all go through the same credit Worker and database. No production binding
changes. Require exactly two reported reservations under distinct grants and
test revocation. The local model index must echo the requested automatic
transport, just like the bundled index. The promotional model uses a zero read
rate. If a key has no measured reads, require a null read total, a null input
denominator and zero reporting requests. A reported zero counts towards
coverage. Only the cost calculation substitutes zero for an absent count. See
the
[worked comparison](gateway-free-acceptance.md#independent-real-engine-check).

## Local engine routes

The [two-key test](../tests/lab/gateway-engine-transports.ts) uses LiteSVM,
temporary buyer and seller profiles, local TLS certificates and a private Iroh
endpoint. With `GYBLOS_LAB_VLLM_PORT` set it tests just the CPU service above.
For Ollama and llama.cpp, run the following separately with the same pinned
Qwen3 tokenizer and a preinstalled Qwen3 0.6B Ollama manifest. Leave loopback
ports 18570 and 18571 free. The test stages copies of the verified model files
for its own processes. The sequential check uses one seller slot. The overlap
check separately configures the engine and seller for the requested width.

```sh
(
  set -eu
  root=$(mktemp -d)
  trap 'node -e "require(\"node:fs\").rmSync(process.argv[1],{recursive:true,force:true})" "$root"' EXIT
  env -i PATH="$PATH" HOME="$root" TMPDIR="$root" \
    GYBLOS_HOME="$root/user" GYBLOS_LAB_HOME="$root/lab" \
    OLLAMA_MODELS="$OLLAMA_MODELS" GYBLOS_LAB_QWEN3_TOKENIZER="$GYBLOS_LAB_QWEN3_TOKENIZER" \
    node --import tsx --test --test-concurrency=1 tests/lab/gateway-engine-transports.ts
)
```

Run each engine with an Iroh seller, an HTTPS seller and a dual seller with
automatic selection. Require two separate keys, one opening, two generations, an
unchanged channel ID, a terminal stream marker and no remaining holds. With one
unit per input token and two per output, independently compute each signed
charge as the ceiling of 104 percent of the base. Compute each credit capture as
the ceiling of the same base divided by 0.945. Sum the individually rounded
amounts. The two books can differ. Neither a deposit nor a second key counts as
another generation. The test provisions synthetic accounts and balances.

| Local server  | Serving limit                         | Iroh    | HTTPS   | Dual with Auto |
| ------------- | ------------------------------------- | ------- | ------- | -------------- |
| Ollama        | One parallel generation               | 34 → 68 | 34 → 68 | 34 → 68        |
| llama.cpp     | One parallel generation               | 34 → 68 | 34 → 68 | 34 → 68        |
| vLLM 0.35 CPU | Two engine sequences, one seller slot | 28 → 62 | 19 → 53 | 34 → 66        |

Each cell shows cumulative signed units after the JSON reply and after the
stream on the same channel. Token counts can change with decoding. Check the
formulas and accounting identities independently of these example totals. The
vLLM container was limited to four virtual CPUs and 7 GiB of memory.

Repeat the nine combinations with two separate accounts. Start on a cold buyer
and delay engine execution until all requests reach its entry point. Require one
opening, the negotiated window, one dispatch per request and unique IDs. Release
the barrier and match each ID to its owner's Activity, key and capture. Require
zero remaining holds for both accounts and the sum of the individually rounded
channel charges. An automatic dual buyer uses Iroh while it is healthy. Fail if
a missing protocol silently moves that run to HTTPS.

| Local server  | Iroh   | HTTPS  | Dual with Auto |
| ------------- | ------ | ------ | -------------- |
| Ollama        | 2 / 68 | 2 / 68 | 4 / 128        |
| llama.cpp     | 2 / 68 | 2 / 68 | 4 / 128        |
| vLLM 0.35 CPU | 2 / 68 | 2 / 68 | 2 / 68         |

Cells give concurrent admissions and cumulative signed test units. The
four-request case uses two keys per account, preserving the two-request account
limit. The barrier measures concurrent admission to the engine. It cannot
establish simultaneous GPU execution or production throughput.

## Shared workload and signed settlement

[Gateway scale](../tests/lab/gateway-scale.ts) offers a controlled baseline, a
[loopback engine](../tests/lab/gateway-scale-engine.ts) and an independent
[validator switch](../tests/lab/gateway-scale-validator.ts). Put `llama-server`
on `PATH` and set `OLLAMA_MODELS` to the absolute path to the Ollama model store
containing `qwen3:0.6b`. The lab verifies the pinned manifest and stages the
weights for llama.cpp in a disposable directory. Keep both flags for the
combined check. Omitting the engine selects synthetic streams. Omitting the
validator selects a controlled settlement backend. Never infer an on-chain
result from the latter.

```sh
(
  set -eu
  root=$(mktemp -d)
  trap 'node -e "require(\"node:fs\").rmSync(process.argv[1],{recursive:true,force:true})" "$root"' EXIT
  shared_workload() {
    env -i PATH="$PATH" HOME="$root" TMPDIR="$root" \
      GYBLOS_HOME="$root/user" GYBLOS_LAB_HOME="$root/lab" \
      GYBLOS_LAB_TOKEN="$GYBLOS_LAB_TOKEN" \
      OLLAMA_MODELS="$OLLAMA_MODELS" "$@" \
      node --import tsx --test --test-concurrency=1 tests/lab/gateway-scale.ts
  }
  shared_workload
  shared_workload GYBLOS_LAB_SCALE_VALIDATOR=1
  shared_workload GYBLOS_LAB_SCALE_ENGINE=llama.cpp GYBLOS_LAB_SCALE_VALIDATOR=1
)
```

1. Create 100 invited accounts with a simulated GitHub issuer, separate keys and
   synthetic balances. Opt each account in. Run the Worker handlers, local
   database and a test bridge to the merchant pair. The connector uses HTTP on
   loopback. This exercises the HTTPS merchant contract without a remote
   network, public TLS or live OAuth. Stripe stays off.
2. Issue ten waves of 100 streams. Reuse the same idempotency value across
   owners within a wave. Hold final usage behind a barrier until 100 separate
   reservations exist. The server has eight generation slots. A wave measures
   100 admitted operations. It does not measure simultaneous GPU generations.
3. After first text, stop 20 customer streams during the fifth wave. Let the
   upstreams complete and verify all lines. Restart both merchant peers. In
   validator mode wait the real 60-second minimum, run two concurrent receipt
   sweeps and run a third. Require exactly 20 lookups. Replay all 100 requests
   in that wave and require 409 with the original IDs and no extra execution.
   For each completed request, compare the full visible text with the upstream
   in memory and require a finish reason and the final stream marker. Keep
   generated text out of diagnostics.
4. Compare each key's Activity, held and available balances, charge and usage
   with the [independent calculation](../tests/lab/gateway-scale-usage.ts).
   Check exactly 1,000 upstream IDs, 1,000 captures, ten batch approvals, one
   open channel, no outstanding reservations and one final distribution.
   Disabled, missing or invalid cache observations stay unknown. The timing
   snapshot still reflects what was delivered. The reconciled usage view can
   recover additional observations from acknowledged receipts.
5. [Compare deliveries and balances](../tests/lab/gateway-scale-metrics.ts).
   Keep 980 successes and 20 cancellations. Lose an acknowledgement and replay
   the outbox. Count each completed delivery once and match its account and
   completion time. Compare counts, replays and fingerprints independently for
   each UTC day, respecting the ten-account minimum. The controlled clock
   crosses midnight after 400 successes, with 580 on the next day. The fixture
   deduplicates 64 events. Verify four separate groupings by seller, buyer,
   model and provider. Never sum these views together.

| Fixture                                     | Input / output tokens | Credit capture in micro-USD | Approved | Seller | Protocol fee | Program remainder | Returned |
| ------------------------------------------- | --------------------: | --------------------------: | -------: | -----: | -----------: | ----------------: | -------: |
| Controlled usage                            |      25,000 / 149,500 |                      97,000 |   95,350 | 91,688 |        3,661 |                 1 |  904,650 |
| llama.cpp with eight output tokens per call |        31,000 / 8,000 |                       8,000 |    7,000 |  6,731 |          268 |                 1 |  993,000 |

The controlled engine reports 12,000 cache reads over 1,000 calls. A local
llama.cpp example reports 29,760 reads over 1,000 calls, including 600 reads
from the 20 recovered lines. Those lines contribute 620 inputs, 160 outputs, 160
micro-USD captured and 140 test units approved. They are already in the table
totals. Real cache usage varies with scheduling. Compare each line with its
original upstream observation, including zero or absence.

The last five columns use atomic units of a disposable local mint. Require
seller, fee and program remainder to sum to approval, and approval plus return
to equal the single 1,000,000 deposit. Check the buyer's final balance against
its initial 2,000,000 less approval. Recompute each rounded line before summing.
The difference between retail and approval is gross spread before other costs. A
cancellation is billable in this fixture because the seller finished, the buyer
verified the entire line and the batch was approved. A disconnect alone proves
neither consumption nor a release.

## First visible text and model changes

Run the [route comparison](../tests/lab/gateway-route-benchmark.ts) first with
Ollama and llama.cpp, then with the dedicated vLLM port. Use the isolated
environment described above. Put `ollama` and `llama-server` on `PATH` and pass
`OLLAMA_MODELS`, `GYBLOS_LAB_GGUF` and `GYBLOS_LAB_QWEN3_TOKENIZER`. Leave
`GYBLOS_LAB_VLLM_PORT` unset for the first run. Use the loopback port for the
second. These commands belong inside a temporary home.

```sh
GYBLOS_LAB_ROUTE_WINDOW=2 node --import tsx --test --test-concurrency=1 \
  --test-name-pattern='direct vs' tests/lab/gateway-route-benchmark.ts
GYBLOS_LAB_ROUTE_WINDOW=2 GYBLOS_LAB_VLLM_PORT=18497 \
  node --import tsx --test --test-concurrency=1 \
  --test-name-pattern='direct vs' tests/lab/gateway-route-benchmark.ts
node --import tsx --test --test-concurrency=1 tests/lab/model-switch-local.ts
node --import tsx --test --test-concurrency=1 \
  --test-name-pattern='C03 paired (first|control)' tests/lab/channel-benchmark.ts
node --import tsx --test --test-concurrency=1 \
  --test-name-pattern='C03 paired first' tests/lab/channel-cost.ts
```

Warm the engine before opening a channel. Use the same model and a context of
2,048 tokens on both paths. Verify the
[effective Ollama settings and trial order](../tests/lab/gateway-route-context.test.ts).
Without an explicit setting the local seller selects 8,192 tokens. Alternating
contexts makes the comparison sensitive to which request runs first.

A long comparison can cross a seller readiness renewal. Count private
`readinessProbes` separately. Only the configured warmup prompt and limit with
its cancellation signal and no other input fields qualify. A normal chat or a
metered request with the same text still counts as work. Require one seller
generation and one approval per successful inference. Check the actual
cumulative balance and every Gateway capture even if a probe ran.

If the measured series finish before a renewal, repeat a single Gateway series
on a slower local CPU profile. Keep the original deadlines and separate its
times from the comparison above. A run with zero probes cannot demonstrate
renewal. Require a positive probe count, one channel opening, exactly 21 user
generations, 2,079 approved units and 2,121 micro-USD captured.

```sh
GYBLOS_LAB_ROUTE_WINDOW=2 GYBLOS_LAB_VLLM_PORT=18497 \
  node --import tsx --test --test-concurrency=1 \
  --test-name-pattern='direct vs Gateway over iroh with vllm .*2' \
  tests/lab/gateway-route-benchmark.ts
```

Measure dispatch to the first nonempty text seen by the client and to stream
completion. [Route samples](../tests/lab/gateway-route-sample.ts) also track
headers and the buyer's request phases. Keep the opening pair separate. Use
twenty warm pairs, ten starting with each path in alternating order. Record the
order with each pair. Use nearest-rank p50 and p95, the tenth and nineteenth
sorted observations respectively. Compare the direct reference paired with each
path. The engine, stream parser, seller, buyer and selected transport are local.
The Gateway runs through its local handler and connector. The comparison uses
LiteSVM. Separate validator tests below verify settlement.

A sequential channel and a negotiated window of two both serve requests one at a
time in this comparison. In the 31-input, 32-output fixture each series has one
opening, 21 generations and 2,079 signed atomic units. Gateway series also
require 2,121 micro-USD captured and zero held. The sequential target of 64
releases the entire reply. The early target of eight releases a verified prefix
plus its separator, nine tokens in this fixture. The first visible text can
improve even when completion slows. Keep the seller's configured capacity and
existing payment defaults. Small samples, local scheduling, cache state and CPU
inference limit comparisons.

The table shows local examples in milliseconds. Each cell gives the sequential
value followed by the window of two. The direct column uses the reference paired
with the Gateway. The cold column includes opening a channel. The other columns
report warm p50. The two profiles have the same final charge even when they
release different amounts of text in the first fragment.

| Engine    | Transport | Direct first | Buyer first | Gateway cold first | Gateway warm first | Gateway warm finish |
| --------- | --------- | -----------: | ----------: | -----------------: | -----------------: | ------------------: |
| Ollama    | Iroh      |      13 / 14 |   375 / 268 |          788 / 683 |          380 / 269 |           482 / 482 |
| Ollama    | HTTPS     |      13 / 12 |   338 / 232 |          657 / 559 |          344 / 237 |           460 / 444 |
| llama.cpp | Iroh      |        9 / 9 |   375 / 264 |          793 / 696 |          378 / 269 |           480 / 481 |
| llama.cpp | HTTPS     |        8 / 8 |   337 / 230 |          704 / 577 |          336 / 232 |           444 / 441 |
| vLLM CPU  | Iroh      |    189 / 189 | 2,706 / 993 |      3,092 / 1,822 |        2,720 / 993 |       2,816 / 2,826 |
| vLLM CPU  | HTTPS     |    191 / 192 | 2,739 / 981 |      3,050 / 1,323 |      2,707 / 1,004 |       2,811 / 2,890 |

Use the [full ledger check](../tests/lab/gateway-route-sample.ts) for Gateway
runs. The console returns 30 recent movements. Each call has a hold and a
capture, so a 21-call series can show only 15 recent captures. Require one
capture for each response ID in the local ledger. Match its owner, resolved
call, cost and approval. Require zero captures on direct buyer runs, and exclude
request IDs from timing reports.

[Switching models](../tests/lab/model-switch-local.ts) uses Iroh and
`solana-test-validator` with two sellers. Start with two deposits available. Go
from Qwen3 on llama.cpp to Qwen2.5 on Ollama and back to Qwen3. Verify two
openings, the original channel on return, three distinct charges and a
reconciled close on each channel. A local example measured opening or reuse at
395 / 653 / 7 ms and first text at 773 / 1,701 / 204 ms. Reusing the channel
still requires a request, inference and a verified response. The two channels
approved 86 and 61 atomic units. The final buyer, seller, fee and program
balances were 1,999,853 / 140 / 5 / 2. Another sample measured opening or reuse
at 401 / 639 / 4 ms and first text at 788 / 1,656 / 212 ms. The middle response
had five output tokens instead of twelve. That channel approved 46 and the buyer
ended with 1,999,868. Recount the response on each run. This tests switching
sellers and reusing a buyer pool. See the
[same-seller transport tests](../tests/https-channel-switch.test.ts) for the
independent transport contract.

[Paired bursts](../tests/lab/channel-benchmark.ts) use native Iroh, a real local
validator, an already open channel and 96 generated tokens. Compare widths 1, 2,
8, 16 and 32. Check 79 channel generations including warmup, 80,264 approved,
919,736 returned and no pending reservation for either engine. Check peak engine
calls separately from admitted requests. Do not add the durations of overlapping
phases.

| Width | Ollama direct / Iroh first | llama.cpp direct / Iroh first | Ollama Iroh finish | llama.cpp Iroh finish |
| ----: | -------------------------: | ----------------------------: | -----------------: | --------------------: |
|     1 |                   11 / 133 |                       8 / 136 |                518 |                   569 |
|     2 |                   15 / 176 |                      12 / 218 |                782 |                   858 |
|     8 |                   65 / 663 |                      56 / 420 |              2,636 |                 1,901 |
|    16 |                  134 / 980 |                      73 / 735 |              4,021 |                 3,656 |
|    32 |                163 / 1,785 |                   125 / 1,436 |              8,231 |                 7,259 |

Values are warm p50 times in ms with the early target. At width 32, p95 first
text was 3,191 ms on Ollama and 2,652 ms on llama.cpp. With the uniform target
of 64, first text took 3,105 and 3,141 ms at p50, and 4,511 and 4,433 ms at p95.
Median completion took 7,004 and 6,823 ms. In this example the early target
delivered text sooner but delayed completion on both engines. Keep H58 open and
repeat on the target host.

A separate [instrumented comparison](../tests/lab/channel-cost.ts) checks
signature, verification and journal publication counts. At width 32, each engine
needed 128 approvals. Ollama and llama.cpp recorded 646 and 647 journal
publications respectively. The union of file and directory sync intervals
covered 6,047 and 6,074 ms in bursts of 8,178 and 8,241 ms. Signature creation
covered 22 and 21 ms. Serialization covered 58 ms on each engine. These
intervals overlap. Instrumentation changes elapsed time. Investigate durable
publication and final approval queues before changing cryptography. Never weaken
sync, recovery or proof checks to improve a timing.

## Paid benchmark

Budget up to one hour for the full fourteen generations of each local CPU
profile. Seven direct generations alone can consume most of twenty minutes on a
single inference thread. The outer deadline only covers this lab process and its
local validator. Keep the production request, reservation and settlement limits
unchanged. Use the same worker thread count, context limit, generation cap and
model files for both paths. Record cancelled runs separately. A partial baseline
is insufficient to infer transport overhead.

Run one initial request and six independent repeats for each path. Keep the
client sequential. The default rehearsal streams text and approves once at the
end. The Qwen3.6 profile in beta.20 uses this path because its tokenizer does
not offer stable prefixes. Exercise this mode explicitly on Qwen3-0.6B with
blocks disabled. This does not test the large model or its tokenizer. The two
optional controls use the small model's support for verified prefixes. One uses
the sequential block profile. The other uses a negotiated two-slot window with
one caller. All three use the same prompt, 128-token ceiling, rates and engine.
The window can deliver its first verified prefix after a target of eight tokens.
The sequential block profile targets 64. A stable prefix can require further
tokens. The comparison changes the profile and does not isolate a single cause.
Measure channel opening separately. The lab constructs a quote and times
execution after opening. Real CLI timing can also include discovery, quote
selection and funding. Report first visible text, total and output tokens per
second for each row. Keep the first row of each series distinct from the initial
smoke. Exclude only the smoke from series medians.

Use 0.06 and 0.60 USDC per million input and output tokens as seller settings.
Gross rates are 62,400 and 624,000 atomic units per million. Check each approval
as the ceiling of the total weighted token count divided by one million. Require
the same channel, no missing increment, identical cumulative amounts on both
sides, zero outstanding reservations, closure on the validator and an
independently reconciled buyer balance. Exclude stopped and incomplete responses
from a completed comparison. Preserve financial evidence for any failed run and
investigate before considering a retry.

### Recover the local benchmark

Set a ceiling of 20,000 test units across all seven paid requests. The deposit
is a separate 1,000,000 units. Before each quote subtract all prior approvals
from the ceiling. Stop on exhaustion. For every completed request, compare the
independently counted tokens at the gross rates above with the signed change in
the channel. Keep the smoke in the total and out of the timing medians.

The [rehearsal](../tests/lab/multiplychain-local.ts) collects each side's
receipt evidence during inference. After timing, use the same ephemeral
identities as the Iroh endpoints to sign both observations. Write the pairs to
the private buyer receipt queue. Disconnect the transport, dispose and reopen
both payment journals and read the queue afresh. Require seven matching pairs on
the same channel in request order. Verify both token counts, the approval
increment, each cumulative boundary and an agreed verdict. Reject an absent
half, a different request, a changed count and a duplicate sample. See the
[negative cases](../tests/lab/multiplychain-recovery.test.ts).

Before settlement the buyer must have 1,000,000 units outside the deposit. After
settlement require the initial 2,000,000 less the approved total and no extra
generation. This is an in-process restart of the stores with a local validator.
It does not exercise public receipt delivery, a packaged client restart or a
remote seller. The buyer's
[execution check](../packages/node/src/batch-buyer-execution.ts) verifies the
seller-signed quote against the channel terms. The peers are fixed for this
exercise. Test live discovery, seller selection and the deployment's identity
policy separately. Keep the larger model and seller requirements of the offline
kit unchanged.

### CPU profile comparison

Use Qwen3-0.6B, local vLLM 0.35.0 in FP32, three inference threads, four virtual
CPUs and 7 GiB of memory. The channel uses direct Iroh and a local
`solana-test-validator`. Times below are milliseconds. Opening is a single
measurement per channel. Other columns are medians of six requests per path,
excluding the smoke, discovery, quoting and opening.

| Approval profile              | Open | Direct first text | Iroh first text | Direct total | Iroh total |
| ----------------------------- | ---: | ----------------: | --------------: | -----------: | ---------: |
| Final only, variable CPU load |  510 |              1262 |          1242.5 |        63766 |    54845.5 |
| Final only, repeat            |  534 |             252.5 |             305 |      12638.5 |      16118 |
| Two slots, target 8 tokens    |  713 |             213.5 |          1331.5 |        11885 |    11828.5 |
| Sequential, target 64 tokens  |  794 |               207 |          7972.5 |        12052 |    14586.5 |

A separate two-slot [local rehearsal](../tests/lab/multiplychain-local.ts) with
one active request and the same model measured 718 ms to open. Across six
repeats, median first text was 240 ms direct and 1,289.5 ms over Iroh. Direct
completion ranged from 11,221 to 17,230 ms with a median of 12,861 ms. Iroh
completion ranged from 10,471 to 12,194 ms with a median of 11,080 ms. Execution
order and changing CPU load can reverse the observed completion order. Each path
used one smoke and six repeats. The seven channel requests reconciled exactly
574 units and a refund of 999,426. Repeat on the seller's hardware before
drawing any inference about GPU performance.

The first direct series ranged from 24,092 to 74,472 ms. Retain it separately to
make host variability visible. All samples had 33 input and 128 output tokens.
All seven channel requests in each profile approved 82 test units per request.
Settlement charged 574 and refunded 999,426 of the 1,000,000 deposit. Final-only
streams before its last approval. The two block profiles wait for a verified
prefix before showing it. Compare their first-text times independently of
opening. These measurements cannot isolate signing cost, predict a remote GPU's
speed or justify changing a seller's negotiated guarantees.

### Offline kit and evidence

The local exercise uses the CLI formatter over actual execution results and the
benchmark parser. It does not launch an interactive CLI or exercise remote
discovery. Treat the smaller model as a functional rehearsal. The standalone kit
requires Qwen3.6-35B-A3B and refuses a free response. Use a single isolated
buyer and seller pair. Check approvals separately from dual-signed receipt
evidence and observed settlement. The public receipt exchange is best effort. A
missing receipt makes the evidence incomplete and never authorizes replay. Keep
signed records private.

To prepare the offline tools, use a fresh private directory and Node 24.

```sh
cp lab/tools/gyblos-benchmark-29.ts "$KIT/gyblos-benchmark-29.mts"
pnpm exec esbuild lab/tools/gyblos-benchmark-receipts.ts --bundle \
  --platform=node --target=node24 --format=esm --outfile="$KIT/benchmark-receipts.mjs"
```

Keep results free of prompts, generated answers, raw API output, tokens,
credentials, personal data and signed records. Retain only aggregate diagnostics
in a handoff. Record failures and independent evidence in
[the acceptance checklist](channel-acceptance.md). Public availability requires
its own [live review](gateway-free-acceptance.md#checks-before-promotion).
