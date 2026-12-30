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
      GYBLOS_LAB_PAID_PROFILE="${GYBLOS_LAB_PAID_PROFILE:-whole}" \
      node --import tsx --test --test-concurrency=1 "$@"
  }
  lab_test tests/gateway-channel-acceptance.test.ts tests/gateway-channel-routing.test.ts \
    tests/buyer-managed-receipt.test.ts tests/gateway-native-recheck.test.ts \
    tests/gateway-native-bridge.test.ts tests/gateway-cache-activity.test.ts
  pnpm gateway:build
  lab_test tests/lab/gateway-cache-view.ts
  lab_test tests/lab/gateway-workerd.ts
  lab_test tests/lab/gateway-credits-local.ts
  lab_test tests/lab/cache-policy-local.ts
  lab_test tests/lab/managed-channel-local.ts
  lab_test tests/lab/gyblos-benchmark-29.test.ts tests/lab/gyblos-benchmark-receipts.test.ts
  GYBLOS_LAB_PAID_PROFILE=whole lab_test tests/lab/multiplychain-local.ts
  GYBLOS_LAB_PAID_PROFILE=sequential lab_test tests/lab/multiplychain-local.ts
  GYBLOS_LAB_PAID_PROFILE=window lab_test tests/lab/multiplychain-local.ts
)
```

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
buyer. Build the console first. The local bundle runs in workerd with disposable
D1 and a Durable Object WebSocket. The OAuth exchange and credit issuer are
local fixtures. No funded channel is required. Check that all free generations
leave both balances unchanged and that each signed promotional charge changes
the correct account by exactly its measured cost. It uses a zero read rate on
the promotional model. Keep a missing counter distinct from zero. See the
[worked comparison](gateway-free-acceptance.md#independent-real-engine-check).

## Paid benchmark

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
