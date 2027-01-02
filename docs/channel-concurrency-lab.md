# Concurrent execution over a single settlement channel

The [proposed adapter profile](adr/0106-concurrent-channel-reservations.md) lets
library callers set `maxInFlight` from 2 to 32 on both whole-request sessions.
Omission or 1 keeps sequential behavior. The standard client and daemon
configurations keep sequential sessions. All funds are synthetic. The adapter
ceiling, the seller's compute capacity and the number of open transport streams
measure different things.

Update the [acceptance checklist](channel-acceptance.md) alongside changes to
the channel implementation or its evidence.

## Reproduce

Use the pinned Node and pnpm versions, the installed native Iroh binding and
IPv6 loopback. Use an isolated checkout with the frozen lockfile installed. Run
the following in a fresh shell with temporary homes.

```sh
export GYBLOS_HOME="$(mktemp -d)"
export GYBLOS_LAB_HOME="$(mktemp -d)"
node --import tsx --test tests/batch-session-window.test.ts
node --import tsx --test tests/lab/channel-concurrency.test.ts
GYBLOS_LAB_SINGLE_APPROVALS=1 node --import tsx --test --test-name-pattern='500 native' tests/lab/channel-concurrency.test.ts
node --import tsx --test --test-name-pattern='500 native' tests/lab/channel-concurrency.test.ts
```

A skipped native test provides no transport evidence. Compare the same stream
count and machine. Repeat with alternating order before drawing performance
conclusions. The individual approval case can be slow. Timeouts are test
watchdogs, not service objectives.

## What the assertions cover

- One synthetic deposit of 1,000,000 atomic units in LiteSVM using the pinned
  SDK and the repository's source-built program fixture. No additional VM sends
  during execution. The settlement observer checks the resulting token balances,
  including the protocol share.
- One native Iroh connection between two loopback endpoints. A test-only ALPN
  carries synthetic request identifiers and deterministic charge amounts. All
  streams are held open before any answers are allowed to complete. Both
  endpoints run in one process. The test negotiates slots and carries APPROVE
  and CLOSE over separate Iroh streams. Opening and reservation calls use direct
  adapter references.
- Independent buyer and seller SQLite databases (WAL, FULL) in the test harness
  reserve maximum cost and enforce slot limits. The first stream stays open
  while a buyer stops another stream, a seller resets a third and the others
  finish. The two zero-charge outcomes are known by construction. The harness
  does not infer a production refund from an arbitrary transport error.
- Only completed positive amounts enter the approval queue. A single writer
  takes up to 32 ready lines per approval without waiting for additional work.
  The per-line amounts are synthetic test expectations. The harness writes a
  private temporary manifest before submitting a grouped bill. Its digest
  identifies the bill in the local journal. The on-chain voucher covers the
  cumulative amount. It does not authenticate the attribution of the lines.
- A lost acknowledgement stops new admissions and queued approvals. Reopening
  both financial adapters from their journals recovers the same authorization.
  The grouped case checks the exact manifest contents and digest. Reacceptance
  leaves the cumulative total unchanged. The harness reopens the databases with
  a new writer epoch. Outstanding work remains held. A failure between
  independent commits still needs reconciliation. This test does not simulate a
  host crash.

## Reading the output

For five streams the three positive charges sum to 180,000 units. For each
larger run there are two zero outcomes, one 400-unit charge, one 200-unit charge
and the remaining successful streams cost 300 units each. The final held stream
costs another 400 units. With 500 streams this gives 400 + 200 + 495 × 300 + 400
= 149,500 charged and 850,500 returned.

The diagnostic interval starts after the streams are open and ends after the
last approval. It includes synthetic response delivery, journal writes and SDK
operations. It excludes channel opening, stream creation, inference and final
settlement. Group size depends on when results become ready.

## Local validator and real inference

Use a disposable machine with IPv6 loopback, the native Iroh binding and free
local ports 18290–18490, 18497–18499, 18661, 18858–18860 and 18918. Run one copy
at a time. Provide Agave 3.1.13 `solana-test-validator`, `ollama` and
`llama-server` on PATH. Supply an existing local Ollama model directory
containing `qwen2.5:0.5b` and the GGUF file for llama.cpp. No download occurs
during testing. Use the repository payment program fixture and the SPL p-token
v1.0.0 program binary with SHA-256
`8190d3f7ceb6cb7a7a8d8924bff89f9f611e15ce1f806f2b6237f3311a98f697`. The bundled
legacy token program failed distribution in this setup.

In the temporary shell above, set these paths to the local artifacts.

```sh
export OLLAMA_MODELS=/path/to/ollama/models
export GYBLOS_LAB_GGUF=/path/to/model.gguf
export GYBLOS_LAB_TOKEN=/path/to/spl_p_token.so
node --import tsx --test tests/lab/channel-engine-check.ts
node --import tsx --test tests/lab/channel-local.ts
```

The explicit integration test creates fresh synthetic signers, a mint and token
accounts, preloads the local validator and waits for finalization. The test
observer verifies the pinned local genesis and projects it to the fixture
network label for SDK compatibility. All RPC calls use loopback. Production
network checks are unchanged. This does not validate public network identity.

The [validator fixture](../tests/lab/channel-validator.ts) creates one
disposable home per invocation. After each case it stops its own process, waits
for the child to close and removes that ledger. The remaining synthetic account
and session files stay available through client teardown. The file hook disposes
the exact homes it created, including those from interrupted setup. A forced
termination of the test runner can prevent these hooks from running. Never sweep
a shared temporary directory by prefix.

Both validator fixtures first claim a loopback startup socket on 18858 and check
that the RPC and WebSocket sockets are free. The startup socket is held until
the validator is ready. The OS releases it after process exit. A long direct
baseline can delay validator startup until another test owns the ports. An
occupied port invalidates that attempt. Never query an existing ledger, stop the
other owner or retry a payment.

Run the [cleanup regression](../tests/lab/channel-validator-cleanup.test.ts) and
the [port conflict check](../tests/lab/channel-validator-busy.ts) serially
without a validator. For a live check, run the two settlement schedules below in
an isolated temporary directory. Confirm that the ledgers appear during
execution and that no fixture homes remain after the runner exits. A
pre-existing sibling must survive both checks.

The buyer requests eight slots and the seller offers two. One reservation is
cancelled before dispatch while another is live. The freed slot is reused. Both
adapters must hold 400,000 units before the engines generate concurrently
through the OpenAI-compatible adapter. A second pair reuses the open channel.
The harness aborts Ollama after its first nonempty fragment and requires
llama.cpp to finish and both owners to settle. The test compares the streamed
bytes and charges 100 synthetic units per delivered byte. It verifies the final
buyer, seller and protocol token balances. This price is a deterministic test
oracle. It does not validate production token pricing. OPEN measures buyer
opening through seller acceptance and a balance read after validator readiness.
The 30-second opening confirmation setting is a recovery window for a deposit
that may already have been sent. Never retry an ambiguous opening to lower
latency. Separate startup, opening, time to first token and close finality.

## Interleaved block validation

Use the [dedicated block profile](adr/0108-interleaved-block-approvals.md) with
two fresh peers. Run each command separately in the shell above.

```sh
node --import tsx --test tests/batch-block-window.test.ts tests/batch-block-parallel.test.ts
node --import tsx --test tests/batch-block-window-native.test.ts tests/session-pool-window.test.ts
node --import tsx --test tests/batch-endpoint.test.ts tests/buyer-routing-owner-release.test.ts
node --import tsx --test tests/channel-loss.test.ts
node --import tsx --test packages/x402-upto-metered/test/receipt.test.ts
node --import tsx --test tests/lab/channel-engine-check.ts
node --import tsx --test --test-concurrency=1 tests/lab/channel-distribution.ts tests/lab/channel-local-blocks.ts
```

The two-stream native regression uses a window of two. The native fixture starts
the seller directory and transport with two compute slots and a synthetic
registry. The application pool test uses the shared buyer library. A paused
consumer must leave the writer available. Interruptions after a signed prefix
must preserve that prefix, release its unused reservation and leave the other
request usable. The pool marker must outlive either completion order. A lost
acknowledgement may only recover the original voucher.

C01 opens a fresh validator channel with a signed width of 500 and limits the
host and Iroh transport to three concurrent operations. Ollama pauses during A's
first output. C starts second on llama.cpp or local vLLM and pauses at its
acknowledged prefix. B starts third on a separate llama.cpp process and must
complete while A and C are paused. Cancel C and check both peers' reservations
before resuming A. Compare the individual bills with the channel total and the
refund. This uses synthetic input usage and a synthetic word meter. This fixture
bypasses the outer buyer router.

For a second engine mix, keep Ollama on Qwen2.5-0.5B and use Qwen3-0.6B for
llama.cpp and the local vLLM alias. The lab disables thinking on these last two
adapters. A short generation could otherwise use the entire 16-token limit
without producing visible text. Check that the streamed fragments account for
the complete visible answer before starting the native schedule. This setting
belongs to the lab and leaves seller model policy untouched.

F02 uses two fresh ledgers with the same deterministic block amounts. Run the
validator fixtures serially because they share ports. One settles at close. The
other submits a claim and settlement for each accepted prefix and checks the
balances before continuing. Require the final successful transaction to reach
finality before reconciling. Compare seller and treasury token balances with
independently computed shares and verify the buyer's exact refund.

R02 uses two loopback sellers, a controlled engine and synthetic ledger. Cut the
connection after durable acceptance and before acknowledgement. Verify that
consulting the pool does not clear doubt while another child is running.
Withhold recovery proof, then restore it and compare signatures in memory. Only
the affected seller must stop admitting work. Keep signatures out of logs. The
native test also loses an ACK on a fourth Ollama call after C01. Wait for the
seller's interrupted request to release its reservation before attempting
recovery over Iroh. Reopen the buyer from its journal. Withhold the first proof
and reject a fifth reservation. Then restore the proof, require the original
signature and time recovery from both the cut and proof restoration. Exercise
the native schedule twice, once settling at close and once with incremental
distribution. Check every request index, the signed prefixes, each payee delta
and the final account balances in both runs.

These cases do not exercise a packaged app, public relay, hosted gateway,
production tokenizer or live payment network.

## Cold opening, seller capacity and crash recovery

Use the local validator and engine prerequisites above. The files share ports,
so run them serially. Only the parent starts the crash fixture. It supplies
temporary paths and disposable signer material through a private pipe. Never run
the child against an existing profile.

```sh
node --import tsx --test tests/channel-cold.test.ts
node --import tsx --test --test-concurrency=1 tests/lab/channel-capacity.ts tests/lab/channel-cold.ts tests/lab/channel-crash.ts
```

To prove settlement at every interruption, run the longer matrix separately. It
uses a new llama.cpp process, temporary signers and a fresh local validator for
each cut. Keep the default run for quick feedback. An unsupported setting must
fail before any engine starts.

```sh
node --import tsx --test tests/lab/channel-crash-proof.test.ts
GYBLOS_LAB_CRASH_VALIDATOR=all node --import tsx --test --test-concurrency=1 --test-reporter=tap tests/lab/channel-crash.ts
```

Require 16 opening observations, 16 generations and 16 final settlements. Each
of the seven cuts before durable voucher storage must return all 1,000,000
units. Each other cut must approve 30 and return 999,970. These are 16
independent experiments. Never add the deposits as if they were one channel. A
refund to the buyer account does not independently clear an unposted API key
hold.

**C02** exercises two schedules. In the fast test all 100 calls start together.
In the validator test, sign the two-slot window in every quote. Enable block
negotiation on the buyer. Check that its durable channel records the same width
while the seller withholds the opening response after the deposit lands.
Dispatch the remaining 99 before cancelling the first caller. Cancel one waiter
in the product burst and 96 in the validator run. Require all remaining callers
to finish on the original channel. The pool drains the opening backlog in
arrival order. Its 128 waiting places are separate from the active leases on a
negotiated window. See [capacity policy](adr/0109-channel-capacity.md). Inspect
the original intent, channel ID, generation count, payer balance and finalized
distribution. The fixture uses the CLI test mint and treasury identifiers on a
fresh loopback ledger with synthetic balances. It has no public RPC or funded
wallet. Inference in these two tests is deterministic.

**C03** checks the single-offer configuration and the production admission
controller. Keep adapters occupied until all N calls have entered. Require an
immediate refusal for N+1, then release the barrier, check every result and
repeat. The local llama.cpp process has two execution slots and can queue
requests internally. At 32 through 500, exercise the same setting with a
controlled engine. Do not report those admissions as simultaneous GPU
generations.

For local CPU vLLM use an offline, self-contained Qwen2.5-0.5B-Instruct
directory with no symlinks outside the mount. Preload the image. Run in a
dedicated terminal and stop it after the tests.

```sh
docker run --rm --pull=never --cpus=3 --memory=8g --shm-size=1g -p 127.0.0.1:18541:8000 -v "$MODEL_DIR:/model:ro" -e HF_HUB_OFFLINE=1 -e VLLM_NO_USAGE_STATS=1 -e VLLM_CPU_KVCACHE_SPACE=1 -e VLLM_CPU_OMP_THREADS_BIND=auto vllm/vllm-openai-cpu:v0.35.0 /model --served-model-name local-qwen --max-model-len 1024 --max-num-seqs 16 --dtype float32 --enforce-eager
```

In the test shell, keep the local validator, llama.cpp and Ollama prerequisites.
Set `GYBLOS_LAB_VLLM=1` to include vLLM in C01. Run each validator fixture
alone.

```sh
node --import tsx --test tests/lab/channel-vllm.ts
node --import tsx --test tests/lab/channel-wide.ts
node --import tsx --test tests/channel-budget.test.ts
```

Record adapter latency for ten bursts of eight requests and sampled JS heap
growth separately from engine memory. F05 builds holds serially with a synthetic
chain. Measure both journal sizes and reservation latency. Restart both peers,
drain in reverse and check the refund. In a separate run interrupt signed
compaction and recover the same proof. These tests isolate journal behavior from
transport, throughput and validator finality.

**R01** uses a fresh child and independent journals for each of 16 cuts. The
parent validates the original opening with its seller observer. For each
validator cut, wait for positive evidence on the local validator. Record the
extra proof wait separately from `OPEN`. This deliberately exercises the proof
required when a seller restores its state, before any request uses that channel.
The parent passes a digest of the proven channel, amount and deposit transaction
over the private pipe. A fresh simulator in the child cannot establish that an
earlier process funded a channel on its own.

The child runs one local generation, uses a fixed synthetic bill and exits
without cleanup at the selected boundary. Require the designated exit code and a
single generation marker. A message port separates submission from acceptance.
The parent reopens the same buyer, seller and API key stores without clearing
locks. It checks each peer's cumulative amount before replaying any pending
signed voucher and verifies no second approval remains. After close, the
refunded amount plus the accepted amount must equal the original deposit.

| Last durable evidence            | Expected recovery                                                    |
| -------------------------------- | -------------------------------------------------------------------- |
| No stored signed voucher         | No new signature. Close at zero even if a signer returned in memory. |
| Signed voucher without buyer ACK | Reuse the original voucher, including after seller acceptance.       |
| Buyer ACK                        | No pending voucher. Both totals equal 30.                            |
| Key reservation without post     | Retain 200 reserved, zero spent and an explicit review block.        |
| Completed post                   | Preserve 30 spent once and zero reserved.                            |

In the default profile the post-send case checks settlement on the local
validator after restart. The remaining cases use synthetic chain observations.
The extended profile uses the local validator at all 16 boundaries. Both
profiles cover simultaneous loss of both journal owners. Independent network
partitions, machine power loss, hosted credit posting and automatic resolution
of blocked keys require separate evidence.

## Shared capacity and cancellation

Run these tests with temporary buyer and lab homes. C04 requires native Iroh,
loopback and OpenSSL. An ephemeral test certificate anchors the HTTPS
connection. Both production listeners share a seller identity, a signed
session/7 directory and one generation limit. A switches its existing channel
from Iroh to HTTPS. B uses Iroh with another identity. Verify independent
deposits and exact amounts for both. T02 uses signed discovery in a separate
recovery test. Interrupt each direction after dispatch. Verify one approval
prefix and receipt with no new generation. Require a reachable, authorized route
before resuming. C05 through C07 use deterministic engine barriers and real
session journals so that stops land at specific checkpoints.

```sh
node --import tsx --test tests/lab/channel-transports.ts
node --import tsx --test tests/transport-auto-recovery.test.ts
node --import tsx --test tests/channel-pressure.test.ts
GYBLOS_PEER_LATENCY_ROUNDS=5 node --import tsx --test tests/lab/peer-latency.test.ts
```

The optional latency comparison alternates protocol order. Read the echo, first
connection and reused connection timings separately from the signed LiteSVM
session. A sample p95 from five rounds can be the slowest observation. Report
the number of samples and avoid extrapolating to internet traffic.

Compare the request counts and exact amounts against the
[acceptance checklist](channel-acceptance.md). Require every case to run. Use
the local validator and real inference procedure above separately for native
streaming, settlement and recovery. Never infer production throughput from the
synthetic workloads.

## Switching between real engines

Use the local validator setup and the
[pinned Qwen3 tokenizer](#native-tokenizer-validation). Use Qwen3-0.6B for the
llama.cpp file and keep Qwen2.5-0.5B installed in the Ollama directory. Reserve
both ports and start with a cold buyer portfolio.

```sh
GYBLOS_LAB_GGUF="$QWEN3_GGUF" GYBLOS_LAB_QWEN3_TOKENIZER="$QWEN3_SNAPSHOT" \
  node --import tsx --test tests/lab/model-switch-local.ts
```

Check the negative control rejects a substituted channel, a third deposit and a
lost charge. A → B → A uses two seller nodes and one payout account. A recounts
tokens and B reports its own usage. Require two cold opens and reuse A's
original identifier and cumulative amount on return. Reconcile the final buyer,
seller, fee and program amounts. Times for opening, first visible text and
completion overlap. Never add them. This exercise has room for two deposits. The
one-deposit app exercise below must first settle the idle seller before
switching.

A local five-run reference uses three turns of up to twelve generated tokens.
Run each repetition with its own validator and model processes. Discard a
repetition if another validator tries to use the same ports. These are medians
in milliseconds, with observed ranges in parentheses.

| Turn                    | Channel preparation |          First text |          Completion |
| ----------------------- | ------------------: | ------------------: | ------------------: |
| A, llama.cpp Qwen3-0.6B |     469 (429–1,274) |     974 (908–1,836) |   1,096 (988–1,979) |
| B, Ollama Qwen2.5-0.5B  |       708 (415–746) | 1,642 (1,489–2,260) | 1,817 (1,619–2,458) |
| A, reused               |            5 (2–13) |       313 (245–541) |       384 (322–760) |

The approved deltas were 43, 61 and 43 synthetic units. A finished at 86. Of two
million units, 1,999,853 returned to the buyer, 140 went to the seller, five
went to fees and two to the program. Recompute on each run from observed tokens.
The warm return also benefits from engine residency. The difference in first
text cannot be attributed entirely to channel preparation. The local validator,
loopback transport and five samples cannot predict production tails.

## CLI and Electron

Run separately from validator tests with the same local model prerequisites,
Electron installed and a graphical session. Use temporary homes as above.

```sh
node --import tsx --test tests/batch-window-negotiation.test.ts tests/channel-ownership.test.ts tests/buyer-routing.test.ts
node --import tsx --test tests/lab/channel-width.ts
node --import tsx --test tests/lab/channel-apps.ts
node --import tsx --test tests/desktop-iroh-bundle.test.ts tests/https-native-independence.test.ts
GYBLOS_DESKTOP_JOURNEY=1 node --import tsx --test --test-concurrency=1 \
  tests/lab/desktop-journey-switch-auto.test.ts tests/lab/desktop-journey-switch-chosen.test.ts
```

The app fixtures use loopback Iroh, a local LiteSVM ledger, test identities,
synthetic discovery and a deterministic word counter. The catalog model is a
fixture alias. The engines run Qwen2.5 0.5B. Both sellers use the normal TOML
parser with `max_concurrent_requests = 4` and `session_window = 4` in
`[limits]`. Omission keeps a sequential channel by default.

The CLI uses Ollama, restarts the buyer and issues four requests together on one
deposit. To test process loss, the local HTTP relay holds the first real engine
bytes before the seller can propose the first checkpoint. Check both journals
for the same request, channel, cumulative charge and positive hold. Kill the
test buyer, restart it and require a verified release on both sides without an
additional charge, deposit or execution. Loss before dispatch or after a
checkpoint can require further evidence. A timeout alone never releases an
unknown hold.

For the CLI renewal check, keep one seller and buyer identity throughout. Start
the seller without a window, send one question, stop the buyer and use its
channels command to settle. Set the next profile only after the two peers agree
on the close. Restart the same seller and repeat with widths 4, 2 and then the
default. This exercises the TOML reader, signed discovery and the actual Iroh
sessions. Check one new deposit, no held requests and distinct channel IDs.
After each close, the wallet must equal its initial balance minus all approvals
so far. The test runs llama.cpp on the loopback VM setup.

In Electron, explicitly enable paid models and check the saved limits before
selecting the cheapest eligible seller. Require an answer from llama.cpp, the
exact USDC amount displayed in the assistant response, agreement with the
seller, and a channel width of four. Every account and payment in this exercise
is synthetic. Run this test separately from the validator and benchmark runs.

The width fixture uses 33 distinct quotes on a single synthetic channel, a
controlled generation barrier and the real journal adapters. Require every
generation to start before any answer is released. Verify a single opening and
33 terminal charges of 80 units. For the pool regression repeat three
four-request bursts with immediate callbacks and again without callbacks.
Inspect the admission limits separately. The default local HTTP queue holds at
most 16 per key and 32 overall. Exercise signed expansion separately with
`tests/buyer-question-window.test.ts`. Keep the public defaults unchanged.

## Financial and version checks

For the released peers, follow the
[source rehearsal](network-compatibility.md#released-source-rehearsal) and run
the [packaged CLI readers](network-compatibility.md#packaged-cli-readers) and
[packaged Desktop buyers](network-compatibility.md#packaged-desktop-buyers). The
offline reader must preserve every journal byte. Use separate runs for the
public beta 22 artifacts and the locally packaged candidate. Reading a channel
is only one part of the restart and settlement matrix.

Run the following groups separately. Use a full local history for the version
matrix. Its helper archives the pinned beta 19 and intermediate width-32 source
revisions into temporary directories and builds the older peers against the
installed dependencies. Git, tar and the native Iroh binding must be available.
No network fetch or package installation is performed.

```sh
node --import tsx --test --test-concurrency=1 tests/batch-window-start.test.ts tests/channel-completion-orders.test.ts tests/channel-slow-receipt.test.ts tests/channel-drain.test.ts
node --import tsx --test --test-concurrency=1 tests/channel-recharge-window.test.ts tests/lab/channel-financial.test.ts
node --import tsx --test tests/lab/channel-seeds.ts
node --import tsx --test tests/lab/channel-versions.ts
```

The top-up fixture uses LiteSVM, a synthetic mint and a controlled engine. It
tests a lost acknowledgement and separate expiry and withdrawal timelines. The
randomized test uses a SQLite reference ledger and simulated restarts. Check
real adapter persistence separately with the six completion orders, the pressure
tests and the crash matrix.

## Native tokenizer validation

Use the same validator prerequisites and a local `qwen3:0.6b` Ollama model. Set
`GYBLOS_LAB_QWEN3_TOKENIZER` to the Qwen/Qwen3-0.6B snapshot
`c1899de289a04d12100db370d81485cdf75e47ca` containing `tokenizer.json` and
`tokenizer_config.json`. Keep local ports 18570 and 18571 free. Run
`node --import tsx --test --test-concurrency=1 tests/lab/channel-qwen.ts` alone.
Use the verified model blobs for both engines. Compare a two-request text window
and a dedicated whole-response tool channel per engine. Recount each side with
the pinned tokenizer, apply eight test units per token and check the final
balance and refund. The cancellation and truncation probes run at the engine
adapter.

## Direct and Iroh benchmark

Use the isolated homes, native Iroh binding, SPL program, local validator and
pinned Qwen3 artifacts above. This comparison needs only the Qwen3 weights and
tokenizer. Run one command at a time on an idle machine. Never supply network
credentials, a wallet or a remote RPC.

```sh
node --import tsx --test tests/lab/channel-benchmark.test.ts
node --import tsx --test --test-concurrency=1 --test-name-pattern='C03 paired control' tests/lab/channel-benchmark.ts
node --import tsx --test --test-concurrency=1 --test-name-pattern='C03 paired first' tests/lab/channel-benchmark.ts
node --import tsx --test --test-concurrency=1 --test-name-pattern='C03 immediate (8|16|32) ' tests/lab/channel-benchmark.ts
node --import tsx --test --test-concurrency=1 --test-name-pattern='C03 immediate 128 ' tests/lab/channel-benchmark.ts
node --import tsx --test --test-concurrency=1 --test-name-pattern='C03 immediate 500 ' tests/lab/channel-benchmark.ts
node --import tsx --test --test-concurrency=1 --test-name-pattern='C03 uniform 500 ' tests/lab/channel-benchmark.ts
node --import tsx --test --test-concurrency=1 --test-name-pattern='C03 queued 2' tests/lab/channel-benchmark.ts
node --import tsx --test --test-concurrency=1 --test-name-pattern='C03 queued 4' tests/lab/channel-benchmark.ts
```

The [benchmark](../tests/lab/channel-benchmark.ts) runs Ollama and llama.cpp
separately. Both use the same verified Qwen3 0.6B weights, 2,048 tokens of
context per slot, 32 configured slots, reasoning off and deterministic sampling
settings. One repeated synthetic chat input costs 31 tokens. Each answer must
contain exactly 96 tokens when recounted from the joined text. Both paths use
the same local engine process and adapter. Repeating the prompt allows prefix
caching. Configured capacity does not prove that all GPU slots were busy.

- **Direct** calls the engine adapter with streaming enabled.
- **Iroh** starts at the buyer session and uses the native session/7 transport
  over loopback, seller admission, the same model adapter, separate pinned
  meters, signed checkpoints and both private journals. Each test has a fresh
  local validator and one funded test channel. The signed window is 32 up to
  that width. The scaling probes use the offered width for the channel and leave
  both model servers at 32 physical slots. `PREPARE`, `OPEN` and `EXECUTE` still
  run for individual calls on this path. Rechecking an existing deposit does not
  fund another channel.
- Warm each path once. Exclude startup, the original deposit, offer creation,
  warm-up and final settlement from request timing. This fixture supplies the
  offer and omits discovery, external identity checks, the application router,
  the hosted gateway and WAN latency. Report the local opening separately.

**Paired profiles.** Both profiles issue the full burst to each path without a
client queue. Run ten bursts of one, six of two and one each of 8, 16 and 32 on
the same warm deposit per profile and engine. Alternate path order within each
repeated width. At larger widths allow the normal control bucket 2.2 seconds
before issuing the buyer burst. The control forces a uniform target of 64. The
first-block profile uses the
[funded window policy](adr/0110-funded-stream-admission.md). Use an explicit 120
requests per minute at the seller. The default uncredited allowance of 30 can
reject a burst of 32 before any sibling completes. Require exactly 79 billable
responses including warm-up, a signed total of 80,264 test units and a refund of
919,736. Compare the first fragment, visible latency and completion time. Use a
quiet host and repeat before attributing a difference to the checkpoint change.

**Immediate dispatch.** To isolate failures, use a separate fresh test per width
and engine at 8, 16, 32, 128 and 500. Run direct first, allow 2.2 seconds for
the peer bucket to refill, then offer all requests to the buyer together. Record
successful responses, failures, calls reaching the adapter, admission refusals
and remaining holds. The immediate tests deliberately fail on any rejection.
Never retry a prompt, clear a hold or calculate full-burst latency from
surviving responses alone.

**Scale probes.** First require successful warm runs through 32. Above 32,
reserve at most 1,200 local units per request for the fixed workload costing
1,016. The smaller ceiling lets all reservations fit in one deposit. Use the
library's explicit seller limits of 129 or 501 requests per minute respectively,
including warm-up. These are test-only transport budgets. They exceed the 120
per-minute configuration file ceiling. Do not extrapolate them to the daemon.
Keep the real quote clock, request deadlines, journal byte budgets and signature
checks. The direct baseline always dispatches the full width. Measure
overlapping adapter calls separately from GPU execution. Retain the failure
counts and holds if a run stops before final settlement.

For one wide burst, record relative start and end times, operation counts and
rejections for the buyer and seller openings, reservations, seller checkpoints
and cleanup. The observer starts after issuing quotes. It retains only counters
and elapsed times. A completed method need not have released a hold. Read both
balances independently. A failed burst can have signed prefixes even when most
answers never finish. Compare approved amounts, avoid treating remaining
reservations as charges and keep incomplete bursts out of latency percentiles. A
local snapshot alone cannot establish settlement or recovery.

**Client queue experiment.** Offer the entire burst together. Only the lab
driver bounds outstanding buyer calls to two or four. Include waiting for a
worker in every client latency, with no automatic retry. Direct dispatch stays
unbounded at the requested width. Use 10, 6, 4, 2 and 2 paired repetitions at
widths 1, 2, 8, 16 and 32 respectively. Alternate which path runs first within
each width. Stop dispatching on failure and drain the calls already started.
Compare the two signed totals and require zero holds after every successful
burst. On a completed schedule, include the warm-up when checking the final
seller, treasury and buyer balances on the validator.

**Reading the output.** Start one monotonic clock per burst. Measure TTFT at the
first nonempty visible text callback and total time at completion of the
corresponding call. Use nearest-rank p50 and p95 across individual requests. At
low widths the small sample makes p95 especially sensitive to noise. Compute
aggregate output tokens/s as total recounted output divided by the sum of burst
completion durations, taking the slowest completion per burst. The seller start
and first text times use the same burst origin. The first chunk is recounted
independently. The adapter peak counts overlapping calls, not simultaneous GPU
generations. The two paths have different admission behavior, so their latency
difference includes queueing and backpressure.

### Funded launch comparison

With a 32-wide session both engines returned all 78 measured answers per profile
without a client queue. For each profile the buyer and seller agreed on 80,264
units including warm-up, and the validator returned 919,736. No application key,
real asset or remote service participates in this experiment.

The shorter first-block profile produced these local measurements. N counts
completed calls across the repetitions per path. Peak counts overlapping adapter
calls on the seller. TTFT and total are p50 / p95 in milliseconds. Sample sizes
are small. In particular the wider rows are single bursts.

| Engine    | Offered |   N | Peak | Direct TTFT |   Iroh TTFT | Direct total |   Iroh total | Direct tok/s | Iroh tok/s |
| --------- | ------: | --: | ---: | ----------: | ----------: | -----------: | -----------: | -----------: | ---------: |
| Ollama    |       1 |  10 |    1 |     18 / 39 |   208 / 264 |    551 / 686 |   789 / 1074 |        170.4 |      112.6 |
| Ollama    |       2 |  12 |    2 |     20 / 34 |   280 / 370 |    633 / 754 |  1067 / 1205 |        291.3 |      172.5 |
| Ollama    |       8 |   8 |    8 |     91 / 94 |   613 / 976 |  1043 / 1043 |  2552 / 2810 |        736.1 |      273.3 |
| Ollama    |      16 |  16 |   16 |   110 / 111 | 1236 / 2304 |  1382 / 1384 |  4674 / 5269 |       1109.6 |      291.5 |
| Ollama    |      32 |  32 |   28 |   164 / 168 | 3011 / 9512 |  2551 / 2552 | 8786 / 10784 |       1203.6 |        283 |
| llama.cpp |       1 |  10 |    1 |     11 / 12 |   146 / 201 |    406 / 415 |    564 / 637 |        236.5 |      166.6 |
| llama.cpp |       2 |  12 |    2 |     15 / 30 |   179 / 252 |    557 / 576 |   837 / 1116 |        343.4 |      210.2 |
| llama.cpp |       8 |   8 |    8 |     57 / 58 |   509 / 778 |    854 / 855 |  2081 / 2336 |        898.5 |      328.8 |
| llama.cpp |      16 |  16 |   16 |     86 / 87 | 1062 / 1977 |  1301 / 1302 |  4145 / 4638 |       1180.1 |      331.2 |
| llama.cpp |      32 |  32 |   32 |   130 / 135 | 2540 / 3720 |  2428 / 2430 |  8603 / 9719 |       1264.4 |      313.9 |

The control keeps the same launch path and uses a uniform target of 64. Both
targeted sizes are soft thresholds. Each row shows the median first fragment
size and the median Iroh times at the two targets in milliseconds.

| Engine    | Offered | First tokens at 64 | First tokens at 8 | TTFT at 64 | TTFT at 8 | Total at 64 | Total at 8 |
| --------- | ------: | -----------------: | ----------------: | ---------: | --------: | ----------: | ---------: |
| Ollama    |       1 |                 65 |                 9 |        732 |       208 |        1106 |        789 |
| Ollama    |       2 |                 65 |                 9 |        849 |       280 |        1482 |       1067 |
| Ollama    |       8 |                 65 |                 9 |        996 |       613 |        2209 |       2552 |
| Ollama    |      16 |                 65 |                 9 |       1778 |      1236 |        4790 |       4674 |
| Ollama    |      32 |                 65 |                 9 |       3268 |      3011 |        8956 |       8786 |
| llama.cpp |       1 |                 65 |                 9 |        394 |       146 |         585 |        564 |
| llama.cpp |       2 |                 65 |                 9 |        590 |       179 |         909 |        837 |
| llama.cpp |       8 |                 65 |                 9 |        975 |       509 |        2040 |       2081 |
| llama.cpp |      16 |                 65 |                 9 |       1428 |      1062 |        3536 |       4145 |
| llama.cpp |      32 |                 65 |                 9 |       2599 |      2540 |        7166 |       8603 |

The shorter target improved the median first visible text at low widths. A fixed
96-token response can require an extra signed prefix. At width 32, Ollama
first-text p95 increased from 5,583 to 9,512 ms. On llama.cpp the full-response
median rose from 7,166 to 8,603 ms. Do not infer an improvement in tail latency
or throughput from the first token. The machine's load varied across profiles
and the timing includes local storage. Repeat on a quiet host before setting a
performance objective.

### Scaling beyond 32

Series A used the original 32-position release budget with the wider launch
budget. Series B added independent admission for eligible releases and recorded
stage times. Series C additionally reserved spare QUIC stream credits. Series D
retains C and uses the original uniform 64-token target at 500. Series E repeats
500 with no override after limiting early delivery to negotiated widths 2
through 128. A, B and C targeted eight tokens for the first fragment, including
the historical 500-wide probes. Reproduce the final behavior with
`C03 immediate` and the explicit control with `C03 uniform 500`. Current
immediate runs at 500 use 64 throughout. The paired profiles through 32 above
preceded both of these changes. Each engine received one burst per width, series
and path with 32 engine slots. All direct calls completed. Both series used real
time and fresh local deposits. These are stress tests of the session library
with the test-only seller rate settings above. The host load differed across
runs.

Reached counts calls to the seller adapter and peak counts overlapping calls.
Approved and reserved are buyer / seller test units, including the approved
warm-up. Only complete schedules proceed through close and reconciliation. A
request can sign a prefix and still fail to return a complete answer.

| Series | Engine    | Offered | Direct | Reached | Peak | Iroh complete | Failed |        Approved |     Reserved |
| ------ | --------- | ------: | -----: | ------: | ---: | ------------: | -----: | --------------: | -----------: |
| A      | Ollama    |     128 |    128 |     128 |  126 |           128 |      0 | 131064 / 131064 |        0 / 0 |
| A      | llama.cpp |     128 |    128 |     125 |  125 |           125 |      3 | 128016 / 128016 |        0 / 0 |
| A      | Ollama    |     500 |    500 |     445 |  445 |             8 |    492 | 242416 / 242416 | 31200 / 1200 |
| A      | llama.cpp |     500 |    500 |     445 |  445 |             8 |    492 | 241304 / 241304 |  28488 / 888 |
| B      | Ollama    |     128 |    128 |     128 |  124 |           128 |      0 | 131064 / 131064 |        0 / 0 |
| B      | Ollama    |     500 |    500 |     445 |  445 |           445 |     55 | 453136 / 453136 |        0 / 0 |
| B      | llama.cpp |     128 |    128 |     128 |  128 |           128 |      0 | 131064 / 131064 |        0 / 0 |
| B      | llama.cpp |     500 |    500 |     445 |  445 |           445 |     55 | 453136 / 453136 |        0 / 0 |
| C      | Ollama    |     128 |    128 |     128 |  128 |           128 |      0 | 131064 / 131064 |        0 / 0 |
| C      | Ollama    |     500 |    500 |     500 |  500 |           218 |    282 | 506760 / 506760 |      0 / 192 |
| C      | llama.cpp |     128 |    128 |     128 |  128 |           128 |      0 | 131064 / 131064 |        0 / 0 |
| C      | llama.cpp |     500 |    500 |     500 |  500 |           131 |    369 | 488032 / 488032 |    192 / 376 |
| D      | Ollama    |     500 |    500 |     500 |  414 |           500 |      0 | 509016 / 509016 |        0 / 0 |
| D      | llama.cpp |     500 |    500 |     500 |  423 |           500 |      0 | 509016 / 509016 |        0 / 0 |
| E      | Ollama    |     500 |    500 |     500 |  420 |           500 |      0 | 509016 / 509016 |        0 / 0 |
| E      | llama.cpp |     500 |    500 |     500 |  421 |           500 |      0 | 509016 / 509016 |        0 / 0 |

For complete bursts only, TTFT and total are p50 / p95 in milliseconds. Each
complete 128-wide run reconciled 131,064 signed units and a refund of 868,936 on
the local validator.

| Series | Engine    | Offered |   Direct TTFT |     Iroh TTFT |  Direct total |      Iroh total | Direct tok/s | Iroh tok/s |
| ------ | --------- | ------: | ------------: | ------------: | ------------: | --------------: | -----------: | ---------: |
| A      | Ollama    |     128 |   2642 / 7386 | 10721 / 20005 |   4976 / 9765 |   37662 / 42530 |       1258.2 |      284.1 |
| B      | Ollama    |     128 |   2637 / 7340 | 10516 / 19243 |   4949 / 9618 |   33968 / 38578 |       1277.6 |        311 |
| B      | llama.cpp |     128 |   2896 / 7691 | 10450 / 19447 |   5248 / 9952 |   34429 / 39528 |       1234.6 |      307.4 |
| C      | Ollama    |     128 |   2650 / 7353 | 10386 / 19288 |   4979 / 9663 |   35426 / 40447 |       1271.6 |      300.8 |
| C      | llama.cpp |     128 |   2729 / 7589 | 11640 / 20080 |   5135 / 9866 |   37721 / 42415 |       1245.4 |      286.5 |
| D      | Ollama    |     500 | 17205 / 34119 | 49817 / 89704 | 19541 / 36583 | 137425 / 155008 |       1257.1 |      306.3 |
| D      | llama.cpp |     500 | 18118 / 35147 | 51150 / 89687 | 20524 / 37526 | 147124 / 166481 |       1217.3 |      285.2 |
| E      | Ollama    |     500 | 17915 / 35294 | 50496 / 92439 | 20329 / 37725 | 145128 / 163865 |       1209.2 |      289.7 |
| E      | llama.cpp |     500 | 18585 / 36474 | 52983 / 93375 | 21092 / 38947 | 146182 / 164376 |       1172.4 |      288.7 |

The failure codes below are the errors that reached the caller. They do not
establish the cause of an engine error or prove that a release succeeded. An
approval and an outstanding reservation have different meanings.

| Series | Engine    | Offered | Session busy | Engine unavailable | Quote expired | Timeout | Internal error |
| ------ | --------- | ------: | -----------: | -----------------: | ------------: | ------: | -------------: |
| A      | llama.cpp |     128 |            0 |                  0 |             3 |       0 |              0 |
| A      | Ollama    |     500 |          181 |                256 |            55 |       0 |              0 |
| A      | llama.cpp |     500 |          177 |                260 |            55 |       0 |              0 |
| B      | Ollama    |     500 |            0 |                  0 |            55 |       0 |              0 |
| B      | llama.cpp |     500 |            0 |                  0 |            55 |       0 |              0 |
| C      | Ollama    |     500 |            0 |                  0 |             0 |     282 |              0 |
| C      | llama.cpp |     500 |            3 |                  0 |             0 |     140 |            226 |

For each incomplete burst where the two approved totals agree, estimate the
approved amount beyond the complete replies. Subtract 1,016 units for each
completed call plus one warm-up at the same price. The difference can include
signed partial prefixes. The calculation assumes the fixed token count for each
completed reply. It cannot identify an individual request or prove client
delivery, a final refund or a charge on a public network.

| Series | Engine    | Offered | Failed | Approved | Complete plus warm-up | Difference |
| ------ | --------- | ------: | -----: | -------: | --------------------: | ---------: |
| A      | llama.cpp |     128 |      3 |   128016 |                128016 |          0 |
| A      | Ollama    |     500 |    492 |   242416 |                  9144 |     233272 |
| A      | llama.cpp |     500 |    492 |   241304 |                  9144 |     232160 |
| B      | Ollama    |     500 |     55 |   453136 |                453136 |          0 |
| B      | llama.cpp |     500 |     55 |   453136 |                453136 |          0 |
| C      | Ollama    |     500 |    282 |   506760 |                222504 |     284256 |
| C      | llama.cpp |     500 |    369 |   488032 |                134112 |     353920 |

The [stage counters](../tests/lab/channel-benchmark-stats.ts) retain aggregate
times only. Series B through E report the last successful return of each
operation in milliseconds from burst dispatch. Checkpoint counts are successful
seller checkpoint calls, including terminal stages. A checkpoint alone does not
prove acceptance of a voucher or delivery of its text.

| Series | Engine    | Offered | Buyer open | Seller open | Buyer hold | Seller hold | Checkpoint calls | Last checkpoint |
| ------ | --------- | ------: | ---------: | ----------: | ---------: | ----------: | ---------------: | --------------: |
| B      | Ollama    |     128 |        433 |         631 |       2239 |       31294 |              512 |           39463 |
| B      | Ollama    |     500 |       1368 |        2162 |       9041 |       18105 |             1780 |          181883 |
| B      | llama.cpp |     128 |        391 |         582 |       2145 |        4531 |              512 |           39876 |
| B      | llama.cpp |     500 |       1435 |        2260 |       9105 |       18953 |             1780 |          183502 |
| C      | Ollama    |     128 |        381 |         581 |       2205 |        4728 |              512 |           40793 |
| C      | Ollama    |     500 |       1416 |        2234 |       9234 |       19568 |             1719 |          191754 |
| C      | llama.cpp |     128 |        392 |         593 |       2579 |        5104 |              512 |           42833 |
| C      | llama.cpp |     500 |       1552 |        2468 |      10090 |       22511 |             1534 |          188485 |
| D      | Ollama    |     500 |       1513 |        2374 |      10579 |       25871 |             1500 |          156644 |
| D      | llama.cpp |     500 |       1484 |        2297 |      10113 |       26745 |             1500 |          168267 |
| E      | Ollama    |     500 |       1654 |        2554 |      10770 |       26149 |             1500 |          165644 |
| E      | llama.cpp |     500 |       1569 |        2425 |      10635 |       26771 |             1500 |          166189 |

The buyer persists its hold before sending execution. The seller
[checks validity](../packages/node/src/batch-session.ts) before entering the
[shared writer](../packages/node/src/batch-block-seller.ts) that orders
reservations and signed blocks. In the original series, that check preceded the
entire queue. The seller now checks again when a window reservation begins. The
storage operation can still finish after a valid reservation has started. These
measurements include transport, waits for other requests, storage and approval
work. They do not isolate disk latency.

[Native credit isolation](../tests/batch-window-streams-native.test.ts) uses the
production Iroh stream handler with synthetic snapshot responses. After three
sequential streams and two rounds of 500, the original handler could stop at 442
simultaneous calls. With the bounded
[credit allowance](adr/0110-funded-stream-admission.md) all 500 reached a
barrier before any response was released. Application slot 501 stayed
unavailable. The barrier measures stream availability only.

At width 500, series C started the model for every request. It completed 218
responses on Ollama and 131 on llama.cpp. The seller made 1,719 and 1,534
successful checkpoint calls respectively. Some requests failed after approving
most of the response. For example, the Ollama difference of 284,256 units is
consistent with 282 approvals covering 31 input tokens and 95 of 96 output
tokens each. This aggregate equality cannot recover their individual histories.
Series D and E each completed with 1,500 checkpoint calls per engine. In E the
automatic policy produced a median first fragment of 65 tokens, 500 complete
responses, zero holds and an exact refund for both engines. Its peak of 420 and
421 overlapping adapter calls differs from the 32 physical model slots and from
the 500 active streams in the isolated transport test. The wider policy avoids
an extra approval on this particular workload. It does not set a general
performance target.

Keep C03 partial. To close the overload findings, require full responses and the
correct refund in repeated cold and warm bursts within real deadlines. For each
failed or cancelled request, independently verify the last signed prefix,
retained proof and release after recovery before reusing its funds. Do not
increase any timeout, clear a journal or retry an uncertain request to obtain a
passing measurement.

### Sustained traffic and execution failures

Use the same isolated Qwen3 setup, pinned tokenizer, native Iroh and local
validator as the direct comparison. Run one process at a time. Never reuse an
interrupted channel for a new workload.

```sh
node --import tsx --test --test-concurrency=1 tests/lab/channel-burst-proof.test.ts tests/seller-execution-phase.test.ts tests/batch-window-admission.test.ts
node --import tsx --test --test-concurrency=1 --test-reporter=tap tests/lab/channel-execution-failures.ts
node --import tsx --test --test-concurrency=1 --test-reporter=tap tests/lab/channel-pressure.ts
node --import tsx --test --test-concurrency=1 --test-reporter=tap --test-name-pattern='C03 (historical|uniform) 500 ' tests/lab/channel-benchmark.ts
```

#### H62 workload

The [fixed comparison](../tests/lab/channel-benchmark.ts) uses the same 500
requests of 96 output tokens on both paths. The historical profile restores the
early delivery threshold for one test only. Require a median first fragment of
nine tokens. Its next target remains 64. Setting every block to eight would
change the entire payment schedule. The uniform control also uses 64 for the
first target. The seller host records local execution phases for failed calls.
Only grouped counts may leave the test. Exclude incomplete runs from latency and
settlement results.

The [rolling comparison](../tests/lab/channel-pressure.ts) starts 500 workers.
Each worker requests another answer immediately after completing one, until
1,000 have started. Every fourth answer has the same target length. Recount 250
answers at each of 8, 32, 64 and 96 tokens with 31 input tokens apiece. Use a
fresh signed quote on every call with the automatic first target on one 500-slot
channel. Retain the 32 engine slots and a lab rate budget of 1,001 including
warm-up. Run the same workload directly on the same server. The lab supplies the
model and offers. This isolates session behavior from the application, public
discovery, identity verification and network distance.

For each request compare the joined stream with the returned text, then compare
the recount against the terminal checkpoint, signature, acceptance and ACK at
the same block index. The
[proof tests](../tests/lab/channel-burst-proof.test.ts) reject swapped amounts,
missing evidence and duplicate registration. Require matching channel IDs, zero
outstanding holds and identical cumulative amounts. The validator checks the
final distribution. Require the buyer to reconcile the same transaction.

Record latency from the start of the request, including signing a new offer on
the Iroh path. Check each duration against the 180-second execution budget. Also
record the shortest remaining offer lifetime at the start of seller reservation
against its separate 30-second limit. Measure adapter time with text callback
waits subtracted, time inside those callbacks and time from adapter return
through acceptance of the terminal voucher on the seller. Adapter time includes
engine queueing. Callback wait includes intermediate payments. Terminal time
includes queueing and durable writes. The last measurement excludes the buyer's
final ACK. Percentiles need not add up.

#### H87 at the ordinary paid rate

Use the same pinned model, temporary homes and local validator as H62. Run each
engine in sequence. Leave the width unset for the original 500-worker stress
test. Select the smaller profile explicitly.

```sh
node --import tsx --test tests/lab/channel-pressure-profile.test.ts
GYBLOS_LAB_PRESSURE_WIDTH=32 node --import tsx --test --test-concurrency=1 --test-reporter=tap tests/lab/channel-pressure.ts
```

Keep 32 requests in flight by replacing each completed call until 96 have
started. The signed warm-up and all 96 calls fit under the ordinary limit of 120
paid requests per minute. Require 24 completions of each length, 62,208 approved
units plus 1,016 for warm-up, zero holds, a refund of 936,776 and a final buyer
balance of 1,936,776. Check the observed request peak separately from
overlapping adapter calls and the peak number of completed generations awaiting
terminal acceptance. Record p50, p95, p99 and maximum terminal wait in
milliseconds, the smallest offer margin and the smallest execution margin. These
are finite direct and Iroh trials on one host. They do not establish a sustained
request rate for the Gateway.

#### H87 with arrivals spread over three minutes

Keep the same width and ordinary rate. Use a separate process for this
comparison. Allow about fifteen minutes for both engines. Each direct and Iroh
series offers 288 requests, one every 625 ms. The timer starts after warmup.
Keep the original schedule when a request takes longer. Measure the actual start
against its scheduled time and reject any launch outside its interval. Waiting
for the scheduled arrival consumes no engine slot. Record the observed peak
separately from the cap of 32. Report delay, first text, completion and terminal
acceptance distributions for each path where applicable. First text and
completion start at the actual launch.

```sh
GYBLOS_LAB_PRESSURE_WIDTH=32 GYBLOS_LAB_PRESSURE_PACED=1 \
  node --import tsx --test --test-concurrency=1 --test-reporter=tap tests/lab/channel-pressure.ts
```

Require 72 requests per length, 186,624 units plus the warmup of 1,016, zero
outstanding holds and a single channel. Verify the 812,360 returned units and a
final buyer balance of 1,812,360 on the local validator. Compare the terminal
backlog and wait to the unpaced 96 requests above. This samples one arrival rate
and one peer pair. Higher rates, independent hardware and the Gateway path need
separate measurements.

A local example with one channel per engine gave the following results in
milliseconds. Request peak and backlog are counts. The backlog tracks completed
engine calls awaiting seller acceptance, excluding the buyer's last
acknowledgment.

| Engine    | Arrivals | Calls | Request peak | Backlog | Iroh first text p50 / p95 | Iroh completion p50 / p95 | Terminal p50 / p95 |
| --------- | -------- | ----: | -----------: | ------: | ------------------------: | ------------------------: | -----------------: |
| Ollama    | Rolling  |    96 |           32 |      21 |             2,977 / 3,396 |             5,841 / 8,364 |      2,619 / 3,479 |
| Ollama    | Paced    |   288 |            2 |       1 |                 144 / 159 |                 352 / 544 |          104 / 120 |
| llama.cpp | Rolling  |    96 |           32 |      28 |             2,609 / 3,362 |             5,541 / 8,188 |      2,896 / 3,755 |
| llama.cpp | Paced    |   288 |            1 |       1 |                 138 / 157 |                 320 / 540 |          102 / 117 |

All 288 starts on each paced path fell in their assigned intervals. The largest
observed start delay was 5 ms across both direct and Iroh paths. These results
distinguish a concentrated burst from arrivals spread over time. They leave H87
open for higher sustained loads and larger backlogs.

#### Fixed 500-request comparison

The original 64-token control completed 500 calls per engine. Iroh completion
p50 / p95 was 105548 / 121165 ms on Ollama and 133735 / 148581 ms on llama.cpp.
The corresponding direct values were 19568 / 36371 and 31282 / 51646 ms. These
earlier measurements used a different seller fixture and host load. Use the
following paired controls to compare the two first targets.

All four final bursts completed 500 direct and 500 Iroh calls apiece. The timer
here starts at dispatch after preparing all offers. The rolling timer also
includes preparation. Each profile has its own direct baseline. Times are p50 /
p95 in milliseconds.

| Engine    | First target | Direct first  | Direct completion | Iroh first    | Iroh completion | Iroh tokens/s | Checkpoints | Peak adapter calls |
| --------- | -----------: | ------------- | ----------------- | ------------- | --------------- | ------------: | ----------: | -----------------: |
| Ollama    |            8 | 17232 / 34196 | 19627 / 36612     | 45384 / 79631 | 125138 / 157652 |         300.8 |        2000 |                500 |
| Ollama    |           64 | 16946 / 33601 | 19308 / 35919     | 26307 / 44052 | 83101 / 110752  |         422.5 |        1500 |                483 |
| llama.cpp |            8 | 29885 / 58294 | 33464 / 61596     | 62694 / 96691 | 141357 / 173302 |         273.9 |        2000 |                499 |
| llama.cpp |           64 | 23044 / 42715 | 26003 / 45152     | 34210 / 53386 | 92137 / 121390  |         386.6 |        1500 |                499 |

The median first fragments contained 9 and 65 tokens respectively. The 64-token
profile saved one checkpoint per call and had the smaller first text and
completion p95 on both engines. The direct timings also varied, especially on
llama.cpp. One repetition per profile cannot isolate how much of the difference
came from scheduling. Keep the automatic target of 64 at width 500. These
measurements do not resolve the smaller widths under H58. Each burst used 501
requests per minute in the lab and its own local deposit. Including warm-up,
both peers approved 509,016 with zero reserved and a refund of 490,984. Each
call matched an independently counted 1,016-unit terminal through signature,
acceptance and acknowledgment.

#### Reservation and completion deadlines

The first observer was attached to a service the transport had already copied.
Discard that run. Forward each exchange to the installed hook and collect timing
data without throwing inside a payment operation. With the observer corrected,
both engines returned all 1,000 replies, yet the positive margin check failed on
both. Checking an offer only before entering the writer left an unbounded wait
relative to its remaining lifetime. Neither result counts as a settlement.

Bounding the admitted checkpoints to 32 and checking the quote again at the
reservation fixed the admission issue. With arrival order alone, Ollama
completed 991 of 1,000 requests. The nine timeouts each retained an approved
95-token prefix worth 1,008. Both peers recorded 648,944 including warm-up, with
no remaining holds. Exclude this incomplete run from refund and latency
comparisons. On llama.cpp, all 1,000 completed but the maximum duration of
177,939 ms left just 2,061 ms. Completion p95 was 161,194 ms. The p95 time
between model return and final acceptance alone was 108,585 ms.

The [writer regression](../tests/batch-window-admission.test.ts) pauses one
checkpoint, lines up 32 more and queues a new reservation. The reservation used
to wait for all 33. Now it follows the first 32. A delayed generation with an
earlier deadline used to trail all 33 as well. It now takes the next vacant
checkpoint place. A tied deadline preserves arrival order. A quote expiring
exactly at admission receives a verified refusal before generation. No deadline,
signed amount or settlement rule changes. See
[the scheduling decision](adr/0108-interleaved-block-approvals.md).

Ranking all work by the request deadline alone exposed a second constraint.
Ollama started 979 calls and 62 failed. llama.cpp started 941 and 43 failed.
Every failed call retained exactly 760 units for 31 input and 64 output tokens.
The respective journal totals were 619,168 and 599,440 with zero reserves on
each peer. Workers stopped refilling on failure. The generic engine code is
insufficient to identify the original causes. Exclude both runs from timings.

An adapter can be blocked in its text callback while its idle timer runs. Track
the longest individual callback separately from cumulative callback time.
Measure the shortest budget first for generation callbacks and preserve the
normal request deadline after the model returns. In the regression test, a live
prefix queued behind 33 finished generations used to follow all 33. It now
follows the 32 already admitted. In the native H85 test, hold the first
checkpoint for one second beyond the adapter's normal idle budget. Require an
explicit timeout diagnostic, the exact approved prefix and an independent
success on the same channel. This isolates one mechanism that the earlier
generic failures alone could not establish.

Both native adapters reported a model timeout when the first checkpoint waited
91,310 ms with the ordinary 90,310 ms idle budget. Each buyer received the
generic engine refusal. Both sides retained 760 signed units, zero holds and
then completed another 16-token call for 376. The local validator confirmed a
total of 1,136, a refund of 998,864 and a final buyer balance of 1,998,864 for
each channel. The injected wait is confined to this fault test.

#### Mixed workload results

Each row covers 1,000 complete calls, including 250 of each length. The direct
and Iroh paths each generated 50,000 output tokens per engine, excluding
warm-up. Times are in milliseconds. The first response measurement ends at the
first nonempty fragment delivered to the caller. Throughput divides total output
tokens by the elapsed duration of the entire workload in seconds.

| Engine    | Path   | First p50 / p95 / p99    | Completion p50 / p95 / p99 | Maximum completion | Elapsed | Tokens/s |
| --------- | ------ | ------------------------ | -------------------------- | -----------------: | ------: | -------: |
| Ollama    | Direct | 21011 / 21550 / 21695    | 21444 / 24156 / 24917      |              25323 |   48010 |   1041.4 |
| Ollama    | Iroh   | 101788 / 136923 / 144547 | 116532 / 144286 / 150187   |             153928 |  254940 |    196.1 |
| llama.cpp | Direct | 29625 / 35894 / 36515    | 31736 / 38988 / 40099      |              40880 |   69956 |    714.7 |
| llama.cpp | Iroh   | 94563 / 155729 / 164795  | 108790 / 162910 / 169812   |             175110 |  253383 |    197.3 |

On Iroh, the first replacement started after 5,073 ms on Ollama and 7,195 ms on
llama.cpp. The last request started after 152,753 and 172,940 ms respectively.
The slowest calls retained 26,072 and 4,890 ms of their 180,000 ms budgets. At
the start of reservation the minimum remaining quote lifetimes were 19,949 and
13,125 ms. Peak overlapping adapter calls were 385 and 368. Both servers had 32
inference slots.

| Engine    | Iroh stage                          |    p50 |    p95 |    p99 | Maximum |
| --------- | ----------------------------------- | -----: | -----: | -----: | ------: |
| Ollama    | Adapter excluding text callbacks    |   1659 |  15092 |  16546 |   17189 |
| Ollama    | Text callbacks per call             |      3 |  30812 |  48077 |   51117 |
| Ollama    | Model return to terminal acceptance | 100975 | 131127 | 134058 |  136414 |
| llama.cpp | Adapter excluding text callbacks    |   1119 |  20754 |  22767 |   24431 |
| llama.cpp | Text callbacks per call             |      4 |  35286 |  62660 |   68582 |
| llama.cpp | Model return to terminal acceptance |  94310 | 127427 | 132781 |  137305 |

The longest single text callbacks took 51,112 and 68,577 ms. These measure one
wait, while the table sums all callback waits for each invocation. Each adapter
refreshes its own idle timer on progress. At peak 495 and 499 model results
awaited terminal acceptance. That stage includes waiting for other requests and
all remaining approvals. The timing cannot attribute the delay to a single
signature, file write or network operation. End-to-end p95 was 5.97 times direct
on Ollama and 4.18 times direct on llama.cpp. H87 tracks this backlog alongside
application admission under H31. One passing workload per engine provides no
sustained service guarantee.

The four verified charges were 312, 504, 760 and 1,016. Multiplying the sum by
250 gives 648,000 units per channel. The warm-up added 1,016. On each channel
the peers agreed on 649,016 approved, zero held and 350,984 refunded. Each buyer
reconciled the seller's local transaction and ended at 1,350,984. All amounts
here are local test units.

#### H63 fault isolation

The [failure lab](../tests/lab/channel-execution-failures.ts) uses the seller
session host and four concurrent calls on one negotiated 500-slot channel. Use
four engine slots. Discard the first model result and throw before delivery.
Break the second call's stream just after the first confirmed prefix. Fail the
third call's writer immediately before persisting its second checkpoint. Allow
the fourth to finish and require a fifth to complete on the same channel. All
three injections use the same exception. Count each deliberate throw at its
source. A control that threw an unrelated error after model return passed the
status, phase and ledger checks but failed the new injection count with zero
model injections. Require exactly one of each. Compare the primary phase and the
local correlation ID of each diagnostic against that invocation. Keep request
IDs in memory only. Check every record for synthetic content and identifiers.
The three phases locate failures in the observed attempt. They cannot
reconstruct the causes of the 226 earlier generic errors.

Ollama and llama.cpp produced the same outcomes. The first lab configuration
omitted the directory's channel window. Restoring the window still left a
two-connection transport limit. The corrected lab applies the negotiated window
and seller limits with the ordinary rate budget. Both engines dispatched all
four calls, then accepted a fifth on the same deposit.

| Injection                   | Buyer code                          | Seller phase | Confirmed output tokens | Charge |
| --------------------------- | ----------------------------------- | ------------ | ----------------------: | -----: |
| Model result discarded      | `PAID_EXECUTION_ENGINE_UNAVAILABLE` | `model`      |                       0 |      0 |
| Interrupted after first ACK | `PAID_EXECUTION_ENGINE_UNAVAILABLE` | `stream`     |                       8 |    312 |
| Second checkpoint failed    | `PAID_EXECUTION_INTERNAL_ERROR`     | `writer`     |                       8 |    312 |
| Healthy sibling             | Success                             | —            |                      16 |    376 |
| Next call                   | Success                             | —            |                      16 |    376 |

Both journals agreed on 1,000 units after the first four operations with zero
reserved. After the fifth call, disconnect, dispose the transport and reopen
both journals from disk. Each retained 1,376 approved and zero reserved. The
seller closed the channel on the local validator. The buyer reconciled the same
transaction, a refund of 998,624 and a balance of 1,998,624. The three failures
produced distinct local correlation IDs. Two buyer codes coincide, so a buyer
code alone cannot locate a failure. These injected failures exercise the
component boundaries. They do not estimate how often a component fails.

#### H150 simultaneous unbilled releases

Run the [concurrent failure cases](../tests/lab/channel-execution-failures.ts)
with the same disposable homes, loopback engine setup and local validator as
H63. Use `--test-name-pattern='H63|H150'` before the file name. Re-run both
engines. The mixed case once retained 1,200 on the buyer and zero on the seller
with 1,000 approved by each. To reproduce the ordering deterministically, pause
the local release, finish an independent request and then permit the first
write. Check the [reader and writer](../tests/batch-window-decline.test.ts)
together. Refresh only the named proof. Never infer a release from a lower
aggregate.

In the second case, discard three real generations before any checkpoint. Wait
for all three durable seller releases before sending the failure replies.
Require the [per-request observer](../tests/lab/channel-burst-proof.test.ts) to
attribute one local publication to all three distinct requests. Verify both
balances, run another generation, reconcile the close and check the buyer's
local token balance. On both llama.cpp and Ollama all three requests released
their holds with zero approved. The fourth generation reused the same channel,
approved 376 and returned 999,624 on close. The buyer ended with 1,999,624. This
exercises an injected failure at a controlled boundary. It does not estimate
production error frequency.

#### H175 exit during two live streams

Run the [engine restart check](../tests/lab/channel-engine-restart.ts) alone
using the pinned Qwen3-0.6B setup from H63, fresh temporary homes, local
llama.cpp, native Iroh and `solana-test-validator`.

```sh
node --import tsx --test --test-concurrency=1 tests/lab/channel-engine-restart.ts
```

Open one channel with two slots and set a target of eight tokens per block.
Start two streams with a limit of 192 tokens each. Pause the two readers as soon
as each sees text. Interrupt only the ready server launched by this test and
wait for its process to exit before resuming the readers. Keep the buyer, seller
and validator alive. Both calls must fail with an engine error. Require each
signed prefix to match seller acceptance and buyer acknowledgement, with no
terminal bill or outstanding reservation. An error before any text belongs to
the separate unbilled path in H150.

Start a fresh engine on the same local endpoint. Keep the original adapter.
Require a third generation on the original channel, 16 output tokens and 376
additional units. The two previous charges must remain unchanged. Reconcile the
close on the validator and check the buyer balance against its initial 2,000,000
units less the three approved amounts. The interrupted streams can have
different signed prefix lengths. Never substitute their output limits for the
measured charges. [H66](../tests/lab/channel-approval-recovery.ts) separately
stops the payment peers at an approval boundary.

### Where channel time goes

Use the same local setup and one process at a time. The
[opt-in profiler](../tests/lab/channel-cost.ts) registers an in-memory Node
loader for the benchmark. It wraps selected call sites in the installed SDK and
the workspace without editing either. Use the ordinary benchmark above for
uninstrumented timings.

```sh
node --import tsx --test tests/lab/channel-cost.test.ts
node --import tsx --test --test-concurrency=1 --test-reporter=tap --test-name-pattern='C03 (paired first|immediate (128|500)) direct' tests/lab/channel-cost.ts
node --import tsx --test --test-concurrency=1 --test-name-pattern='C03 immediate 128 direct .*Ollama' tests/lab/channel-benchmark.ts
node --import tsx --test --test-concurrency=1 --test-name-pattern='C03 immediate 128 direct .*Ollama' tests/lab/channel-cost.ts
```

Time only warm Iroh execution. Each width aggregates the same rounds as the
direct comparison. Exclude quotes, warm-up, open and close. Discard the entire
case on a failure, including a failed final balance check. The lab overrides the
seller rate for 128 and 500. The model servers still have 32 slots.

- `sign` measures buyer voucher creation. `verify` covers seller SDK
  verification, including Ed25519 and reads of the mint and channel from the
  local validator. `edSign` and `edVerify` measure the nested WebCrypto calls.
  Async durations include scheduling and resumption. RPC timing here cannot
  predict WAN latency.
- `journalSyncMs` measures the union of synchronous store copies, record
  validation, reservation sizing, journal encoding and snapshot preparation.
  `serialize` covers `serializeJournal` including its size check. `bytes` counts
  logical UTF-8 bytes across both journals. `prepare` includes the decision to
  compress and any packing and checksum work. `snapshotBytes` counts the UTF-8
  lengths passed to successful journal file writes. Filesystem allocation,
  physical I/O and final file size are separate quantities.
- `publish` starts after encoding. It measures `writePrivateFile`, including
  checks, opening and closing handles, the temporary file write, file sync,
  rename, directory sync on this host and cleanup. `flushMs` merges overlapping
  file and directory sync waits. The store lock check is measured separately.
- [Samples](../tests/lab/channel-cost-samples.ts) retain only phase names,
  monotonic intervals and aggregate counters. `totalMs` sums operation
  durations. `coveredMs` counts time with at least one relevant operation
  underway. Divide by `elapsedMs`, the sum of the P2P burst durations. Different
  rows can overlap with each other and with inference. Never add their
  percentages or treat them as time a rewrite could save. `threadMs` is CPU time
  on the shared Node thread across both peers, excluding the engine and
  validator. Per-operation p50 and p95 use nearest rank.

For each clean approval, require one signature and one verification, both nested
crypto probes and at least one read each for the mint and channel. Expect five
publications per approval (seller checkpoint, buyer intent, buyer voucher,
seller acceptance, buyer acknowledgment). Each request adds two budget checks
and two validated hold transitions. Earlier measurements used one publication
per hold. With grouped holds, measure the actual number of publications across
both peers as `holdPublish`. In a clean burst of N requests expect between
`2 × ceil(N / 16)` and `2 × N`. Check that `validate` counts five steps per
voucher plus two per request. Encoding, file writes, both syncs on this host and
rename must each count five steps per voucher plus `holdPublish`. Recheck the
probes whenever the SDK, runtime or journal changes. Preserve the original
timeout and funding limits.

**Measured scope.** Both local engines used the same Apple M1 Max with 64 GiB of
memory. Host load varied substantially between runs. Compare phases within a
burst. These runs cannot rank the engines. The paired profile reused one deposit
per engine through 32. The 128 and 500 profiles each used a new validator and
deposit. Including one warm-up per channel, the respective signed totals and
refunds were 80,264 / 919,736, 131,064 / 868,936 and 509,016 / 490,984 synthetic
units on both engines. Every included profile released all holds and passed
close and reconciliation. The complete 500 measurements came from independent
repetitions after the failures below.

**Warm Iroh bursts.** Times sum all measured rounds at that width. MB per reply
uses decimal units. Publication includes sync waits. Journal work includes JSON.
Thread CPU is a separate ratio to elapsed time.

| Engine    | Width |      s | Vouchers | Writes | MB/reply | Publish % | Sync waits % | Journal work % | JSON % | Thread % |
| --------- | ----: | -----: | -------: | -----: | -------: | --------: | -----------: | -------------: | -----: | -------: |
| Ollama    |     1 |    5.4 |       40 |    220 |      0.2 |      43.7 |         39.5 |            1.6 |    0.1 |     13.4 |
| llama.cpp |     1 |  13.33 |       40 |    220 |      0.2 |      30.0 |         20.2 |            2.8 |    0.1 |     15.5 |
| Ollama    |     2 |   5.64 |       48 |    264 |     0.42 |      54.1 |         46.0 |            3.3 |    0.2 |     17.3 |
| llama.cpp |     2 |  12.23 |       48 |    264 |     0.42 |      40.3 |         25.8 |            5.5 |    0.3 |     20.7 |
| Ollama    |     8 |   2.36 |       32 |    176 |     0.65 |      80.3 |         70.1 |            6.6 |    0.3 |     27.6 |
| llama.cpp |     8 |   4.81 |       32 |    176 |     0.65 |      65.6 |         43.9 |           10.2 |    0.6 |     27.4 |
| Ollama    |    16 |   4.86 |       64 |    352 |     0.92 |      78.4 |         68.4 |            8.2 |    0.4 |     28.0 |
| llama.cpp |    16 |   9.91 |       64 |    352 |     0.92 |      62.9 |         40.7 |           13.0 |    0.7 |     28.7 |
| Ollama    |    32 |  10.27 |      128 |    704 |     1.44 |      76.1 |         65.2 |           11.4 |    0.6 |     29.7 |
| llama.cpp |    32 |  17.78 |      128 |    704 |     1.44 |      61.9 |         43.2 |           16.9 |    0.9 |     32.2 |
| Ollama    |   128 |  74.15 |      512 |   2816 |      1.8 |      62.2 |         43.3 |           17.6 |    1.1 |     33.9 |
| llama.cpp |   128 |  63.93 |      512 |   2816 |      1.8 |      66.9 |         48.9 |           13.6 |    0.8 |     30.5 |
| Ollama    |   500 | 178.86 |     1500 |   8500 |     4.22 |      60.6 |         50.2 |           28.7 |    2.0 |     44.5 |
| llama.cpp |   500 | 179.93 |     1500 |   8500 |     4.26 |      61.4 |         49.7 |           27.1 |    1.9 |     44.1 |

**Milliseconds per operation, p50 / p95.** Write measures the temporary file
write alone. Publish covers the full durable call.

| Engine    | Width |  Ed25519 sign | Ed25519 verify |          JSON |         Write |         Publish |
| --------- | ----: | ------------: | -------------: | ------------: | ------------: | --------------: |
| Ollama    |     1 | 0.092 / 0.122 |  0.154 / 0.178 | 0.018 / 0.024 | 0.177 / 0.503 | 10.317 / 13.549 |
| llama.cpp |     1 |   0.373 / 1.1 |  0.593 / 1.588 | 0.057 / 0.236 | 0.514 / 1.525 | 16.663 / 27.761 |
| Ollama    |     2 | 0.101 / 0.219 |  0.159 / 0.303 | 0.033 / 0.047 | 0.159 / 0.589 | 10.646 / 16.347 |
| llama.cpp |     2 | 0.335 / 1.669 |  0.845 / 3.371 | 0.096 / 0.365 | 0.521 / 2.204 | 17.088 / 29.022 |
| Ollama    |     8 | 0.106 / 0.158 |  0.157 / 2.871 | 0.044 / 0.058 | 0.154 / 0.415 | 10.529 / 18.331 |
| llama.cpp |     8 |  0.26 / 3.559 |  0.465 / 9.221 | 0.108 / 0.464 | 0.323 / 3.816 | 15.333 / 33.567 |
| Ollama    |    16 | 0.101 / 0.144 |  0.156 / 0.262 | 0.059 / 0.077 |  0.15 / 0.387 | 10.496 / 16.257 |
| llama.cpp |    16 | 0.221 / 1.451 |  0.378 / 2.421 | 0.135 / 0.449 |  0.345 / 2.55 | 14.721 / 36.774 |
| Ollama    |    32 | 0.102 / 0.194 |  0.152 / 0.225 | 0.088 / 0.125 | 0.186 / 0.518 | 10.706 / 15.185 |
| llama.cpp |    32 | 0.197 / 1.124 |  0.296 / 1.798 |  0.16 / 0.612 |  0.399 / 1.76 | 13.294 / 27.787 |
| Ollama    |   128 | 0.198 / 0.802 |  0.323 / 1.372 | 0.231 / 0.595 | 0.405 / 1.698 | 14.203 / 29.393 |
| llama.cpp |   128 | 0.133 / 1.071 |  0.205 / 2.175 |  0.15 / 0.345 |   0.286 / 1.5 |  12.92 / 26.606 |
| Ollama    |   500 | 0.106 / 0.237 |  0.156 / 0.345 | 0.415 / 0.742 | 0.183 / 0.481 |  12.09 / 18.285 |
| llama.cpp |   500 | 0.104 / 0.172 |  0.153 / 0.271 | 0.413 / 0.608 | 0.176 / 0.617 | 11.883 / 20.226 |

**Milliseconds per operation, p50.** SDK operations include the nested crypto
and RPC work where applicable. Copies count direct store clones. Validation
includes any copies made internally by the parser.

| Engine    | Width | SDK sign | SDK verify |  Mint | Channel | Clone | Validate | File sync | Dir sync |
| --------- | ----: | -------: | ---------: | ----: | ------: | ----: | -------: | --------: | -------: |
| Ollama    |     1 |      0.2 |      2.133 | 0.824 |    0.57 | 0.044 |    0.207 |     4.648 |    4.675 |
| llama.cpp |     1 |    0.735 |      8.824 | 2.409 |   2.685 | 0.157 |    0.672 |     5.726 |    5.497 |
| Ollama    |     2 |    0.212 |      2.388 |  0.91 |   0.702 | 0.088 |    0.314 |     4.735 |    4.569 |
| llama.cpp |     2 |    0.598 |      7.861 | 1.945 |   2.401 | 0.267 |    0.966 |     5.649 |    5.341 |
| Ollama    |     8 |    0.223 |      2.338 | 0.932 |   0.716 | 0.129 |    0.391 |     4.655 |    4.525 |
| llama.cpp |     8 |    0.494 |      7.097 | 1.918 |   1.972 | 0.326 |    1.025 |     5.423 |    5.435 |
| Ollama    |    16 |    0.214 |      2.246 | 0.886 |   0.613 | 0.171 |    0.481 |     4.638 |    4.537 |
| llama.cpp |    16 |    0.429 |      4.418 | 1.521 |   1.152 | 0.387 |     1.09 |     5.235 |    5.143 |
| Ollama    |    32 |    0.211 |      2.161 | 0.832 |   0.574 | 0.257 |    0.688 |     4.683 |    4.545 |
| llama.cpp |    32 |    0.387 |      3.733 | 1.327 |   1.005 |  0.49 |    1.277 |     5.155 |    5.091 |
| Ollama    |   128 |    0.368 |      4.045 | 1.353 |   1.192 | 0.683 |    1.671 |     5.375 |    5.197 |
| llama.cpp |   128 |    0.251 |      2.692 | 0.944 |   0.741 | 0.452 |    1.035 |     5.203 |    5.097 |
| Ollama    |   500 |    0.207 |      2.047 | 0.829 |   0.528 | 1.024 |    2.395 |     5.223 |    5.097 |
| llama.cpp |   500 |    0.204 |      2.163 | 0.877 |   0.575 | 1.023 |    2.389 |     5.124 |    4.623 |

**Instrumentation control.** Two adjacent 128-wide Ollama cases with fresh
validators completed with the same approved total and refund. The ordinary
runner delivered 297.1 tokens/s through Iroh (about 41.36 s) and the profiled
runner delivered 295.8 (41.54 s). The observed difference was about 0.44%.
Direct throughput also changed from 1,158.1 to 1,254.3 tokens/s. One pair cannot
isolate instrumentation overhead. The slower 74.15 s profile above also had
lower direct throughput (878.8 tokens/s). Keep it in the matrix. Repeat in both
orders on an idle host before attributing a speed difference to a code change.

**What to optimize first.** At 500, the buyer and seller encoded 2.11 GB on
Ollama and 2.13 GB on llama.cpp over 8,500 durable publications each. Each
publication used a file sync and a directory sync on this host. One or both sync
calls were outstanding for 89.81 s and 89.35 s respectively. The temporary file
write alone had a median below 0.2 ms. Each answer needed three vouchers and 17
publications. Through 128 the early first target required four vouchers and 22
publications for this output. The stream length, initial target and
certification boundaries affect these counts.

For the two complete bursts at 500, the sums of measured Ed25519 calls were 0.51
s and 0.48 s. JSON encoding took 3.51 s and 3.42 s. Store copies and validation
took 47.56 s and 45.05 s. Each seller verification included one mint and one
channel account read, or 3,000 SDK reads per burst. This explains why timing the
entire SDK call as crypto would bias the result. The 500 responses required
178.86 s and 179.93 s through Iroh, with median first text at 58.27 s and 61.96
s. Direct throughput was 1,079.4 and 931.0 tokens/s versus 268.4 and 266.8
through Iroh. This stress test leaves little margin. Avoid recommending this
setting for sellers.

Keep signing and payment logic in TypeScript under the
[Rust criteria](stack.md#when-to-use-rust). No Rust implementation was
benchmarked. The measurements give little reason to port signing or JSON
encoding. First prototype reducing the amount copied and revalidated for an
unchanged record. Compare a journal of durable changes with periodic snapshots
against the current whole-record replacement in the lab. Preserve exclusive
ownership, size limits, validation of recovered state, durability before
signature disclosure and acknowledgment ordering. Inject crashes at each
boundary, including compaction. Never skip a sync to improve a timing. Repeat at
equal concurrency on the intended storage with instrumentation off. Consider a
separate Rust component only if a remaining CPU bottleneck reproduces and a
prototype wins end to end after IPC and revalidation, without sending keys or
payment headers to another process.

**Excluded 500-wide attempts.** Keep the following observations separate from
complete measurements. They occurred on a busy host. They cannot identify the
isolated cost of instrumentation or predict production capacity.

- On Ollama, only 416 direct calls completed. The original lab mapped the 84
  direct errors to a generic payment error. It never started the timed Iroh
  burst. The only approved amount was the warm-up. The
  [failure classifier](../tests/lab/channel-benchmark-stats.ts) now preserves
  allowlisted engine codes on the direct path and counts unknowns separately. It
  cannot recover the missing cause from the earlier sample.
- On llama.cpp all 500 direct calls completed. All 500 Iroh calls reached the
  adapter and started text. Only 204 returned complete replies. There were 199
  busy outcomes, 97 timeouts and zero admission-limit failures. Of 1,404
  checkpoint calls, 1,205 succeeded and 199 failed. These counts do not identify
  which request blocked or why. After 197.05 s the buyer reported 506,656
  approved and 184 reserved. The seller reported 506,648 approved and 192
  reserved. The sum on each side was 506,840 including warm-up. There is no
  final settlement or refund proof for this attempt.

The eight-unit difference matches one output token. One possible explanation is
a terminal voucher persisted by the buyer before the seller accepted it. The
[effective block](../packages/payments-upto/src/batch-block-state.ts) counts a
signed pending voucher and the
[reservation](../packages/payments-upto/src/batch-session-common.ts) subtracts
that amount. The aggregate numbers cannot prove this sequence. For H66,
interrupt immediately after buyer persistence and before seller acceptance.
Restart both peers, reconcile the accepted prefix exactly once, verify every
sibling's signed amount and check the final deposit split. A clean burst on a
new deposit provides no evidence of recovery on the interrupted one.

### Request-level interruption and restart

Use the local engine and validator setup above. The first command uses no model
server. Its two backends exercise the same signed accounting sequence. Run these
commands serially. Never replace the ledger during a case.

```sh
node --import tsx --test --test-concurrency=1 --test-reporter=tap tests/lab/channel-approval-cohort.ts
node --import tsx --test --test-concurrency=1 --test-reporter=tap tests/lab/channel-approval-recovery.ts tests/lab/channel-refused-siblings.ts
node --import tsx --test --test-concurrency=1 tests/batch-window-reconciliation.test.ts tests/batch-window-cut.test.ts tests/batch-window-release.test.ts tests/session-pool-backpressure.test.ts
```

For the 500-hold case, approve one warm-up of 1,016. Hold 500 requests at 1,200
each. Sign 1,008 on one stream and leave it open. Interleave 204 full charges of
1,016 and 295 stopped prefixes of 1,008. Sign the final eight-unit delta on the
original stream and interrupt before seller acceptance. The expected split is
exactly 506,656 plus 184 held at the buyer, and 506,648 plus 192 at the seller.
Restart on the same channel, check both records, close at the accepted prefix,
verify the refund of 493,352 and re-read every charge by request ID, including
compacted rows. No prompt runs in this case. The constructed history is one
possible explanation for the earlier aggregate. It cannot establish which
requests failed in that historical run.

On both the local validator and LiteSVM this interruption persisted across the
restart of both peers. Recovery settled 506,648 once and returned 493,352 from
the original 1,000,000. Both peers archived the proof with no remaining
reservation or pending approval. The sum of 205 complete calls at 1,016
including warm-up and 296 prefixes at 1,008 matched the transfer. Each of the
501 lookups referred to the same settlement transaction. A second recovery did
nothing. The buyer never sent the hidden final signature. Reject the result if
the transaction, channel, amount or interruption evidence disagrees for even one
request.

Keep the LiteSVM clock and its test process on the same simulated instant. Using
wall time for closure with a simulated deposit clock caused a spurious
unavailable result even with three holds. With the clocks aligned, both the
small reproduction and the 500-hold case passed. The validator case uses wall
time throughout. Rechecking all 501 archived charges took 1,120 ms on the
validator fixture and 1,024 ms on LiteSVM.

For real inference, the seller serves Qwen3 over Iroh on a funded local window.
Stop the old transport and both journal owners. Restart both peers with their
original identities and the same deposit. Cut before acceptance of the 95-token
prefix, before acceptance of the 96th hidden token, and after seller acceptance
but before acknowledgment. Record whether the exact authorization was replayed.
Assert that generation counts do not increase during recovery. The three-refusal
case pauses a live generation, admits the three local holds together and makes
the seller refuse each one. Check the surviving ID on both sides before resuming
it, submit a fifth request, restart and close. A separate cancellation cuts
immediately after local admission.

Both Ollama and llama.cpp passed the five independent cases below with the
pinned Qwen3 model, native Iroh and a local validator. Each case opens once. A
replay here uses the existing signature. No case ran the same inference twice.
Amounts use atomic units of the test mint.

| Injected event                                                 | Generations | Identical replays | Final charge |  Refund | Final holds |
| -------------------------------------------------------------- | ----------: | ----------------: | -----------: | ------: | ----------: |
| Sealed terminal missing after 20 completions                   |          21 |                 0 |       21,328 | 978,672 |           0 |
| Signed prefix missing after two completions                    |           3 |                 1 |        3,040 | 996,960 |           0 |
| Accepted terminal with lost ACK after two completions          |           3 |                 1 |        3,048 | 996,952 |           0 |
| Cancellation during local admission                            |           1 |                 0 |        1,016 | 998,984 |           0 |
| Three concurrent refusals, one paused sibling and one new call |           2 |                 0 |        2,032 | 997,968 |           0 |

Before the fix, the cut at local admission left an extra hold. Three
simultaneous refusals left 4,800 held instead of the surviving request's 1,200.
The hidden terminal remained pending after recovery. Both sets of ten
real-engine cases passed after the fix. In the repeat, the journals before the
terminal restart measured 6,516 and 6,464 bytes on llama.cpp and 6,544 and 6,488
on Ollama. All four used the compressed format. For the prefix cut, progress
from 64 to 95 output tokens accounts for a possible 248-unit difference. The
buyer held 192 and the seller held 440 before recovery. Both parties reused the
same signed prefix. These controlled interruptions dispose and reopen the peers
in one test process. They do not simulate hardware failure or identify the cause
of a separate timed-out run.

**After integrating beta 20.** Eleven of twelve checks passed in the first
sequence. Both 500-request reconstructions reconciled 501 charges, including the
warm-up. Review took 2,831 ms on the local validator and 3,225 ms on LiteSVM.
Both charged 506,648 and returned 493,352. All five native Ollama cases and four
of the five llama.cpp cases matched the table. The hidden terminal on llama.cpp
reached `PAID_EXECUTION_TIMEOUT` during the close request. The host was busy,
but the observation alone does not establish the cause. Keep that failure
separate. With unchanged limits the isolated repeat passed, with 20 completed
siblings, zero replays, 21,328 charged and 978,672 returned. The repeat uses its
own test deposit. It cannot prove a settlement on the interrupted validator.
Reproduce the isolated check with

```sh
node --import tsx --test --test-concurrency=1 --test-name-pattern='H66 hidden terminal after both peers restart on llama.cpp' tests/lab/channel-approval-recovery.ts
```

Check API-key allowances independently of channel balances. In the
[key regressions](../tests/buyer-api-key-window-release.test.ts), an unused
allowance of 200 could remain held after cancellation or return prematurely
after an interrupted refusal. Release a pre-dispatch bind only for that
execution. After dispatch require matching financial evidence. Exercise a
seller-only restart, two interrupted paid prefixes, an adjacent zero-charge
request and compaction across four generations. A missing digest must keep the
corresponding allowance under review. Test these cases with synthetic keys and
isolated homes.

### Recovery and storage comparison

Repeat the paired and immediate direct comparisons above with the profiler off.
Use the same Qwen3 weights, both local engines, native Iroh, the local Solana
validator and the same filesystem. Keep the original limits and separate seller
rate override. The automatic first target is eight tokens for the 32-wide shared
window and 128, and 64 for the 500-wide window. Every response has 31 input and
96 output tokens. Offer all requests together. The low-width profile repeats 1
ten times and 2 six times, then sends one burst each at 8, 16 and 32 on the same
deposit. Use fresh deposits for 128 and 500. Each deposit has one extra billed
warm-up. Compare first nonempty text and full responses in ms at p50 / p95.
Throughput is output tokens per second. Direct columns use the new run. The
earlier Iroh columns use the unmodified journal and request handling. Exclude an
entire latency distribution when any call or final accounting check fails.

| Engine    | Width |  Direct first | Earlier Iroh first | New Iroh first |  Direct total | Earlier Iroh total |  New Iroh total | Direct t/s | New Iroh t/s |
| --------- | ----: | ------------: | -----------------: | -------------: | ------------: | -----------------: | --------------: | ---------: | -----------: |
| Ollama    |     1 |       14 / 18 |          220 / 437 |      237 / 254 |     457 / 510 |          790 / 994 |       773 / 842 |      212.1 |        123.9 |
| Ollama    |     2 |       18 / 31 |          305 / 444 |      260 / 373 |     566 / 650 |        1192 / 1547 |     1071 / 1493 |      332.8 |        164.3 |
| Ollama    |     8 |       74 / 76 |         794 / 1297 |     739 / 1270 |     879 / 880 |        4290 / 4638 |     3685 / 4240 |      872.6 |        181.1 |
| Ollama    |    16 |     141 / 145 |        2221 / 4907 |    2377 / 3339 |   1414 / 1415 |      11348 / 12882 |     6660 / 7366 |     1085.5 |        208.5 |
| Ollama    |    32 |     166 / 171 |      13477 / 18417 |    3636 / 5061 |   2412 / 2413 |      36606 / 39158 |   12243 / 14554 |       1273 |        209.9 |
| Ollama    |   128 |   2923 / 7646 |      29733 / 55576 |  15025 / 25221 |  5235 / 10084 |    117367 / 128138 |   45022 / 50552 |     1218.5 |        240.7 |
| Ollama    |   500 | 17483 / 34413 |         incomplete | 60087 / 110035 | 19844 / 36767 |         incomplete | 166657 / 188244 |     1242.4 |          252 |
| llama.cpp |     1 |       10 / 13 |          223 / 333 |      160 / 231 |     441 / 490 |          759 / 941 |       606 / 679 |      215.1 |        156.4 |
| llama.cpp |     2 |       11 / 24 |          397 / 963 |      235 / 303 |     578 / 613 |        1472 / 1906 |      895 / 1311 |        333 |        186.4 |
| llama.cpp |     8 |       60 / 61 |         782 / 1680 |      539 / 835 |     883 / 883 |        3349 / 3910 |     2285 / 2582 |      869.8 |        297.4 |
| llama.cpp |    16 |       88 / 89 |        2003 / 3440 |    1464 / 2633 |   1312 / 1314 |        7355 / 8251 |     5016 / 5577 |     1168.7 |        275.4 |
| llama.cpp |    32 |     140 / 145 |        3471 / 5613 |    2830 / 4278 |   2449 / 2451 |      11934 / 13004 |    9363 / 10432 |     1253.3 |        292.3 |
| llama.cpp |   128 |   3096 / 8291 |      15622 / 28837 |  11244 / 20130 |  5760 / 10673 |      60105 / 67886 |   35802 / 40106 |     1151.2 |        303.6 |
| llama.cpp |   500 | 25316 / 44552 |         incomplete |  52346 / 91286 | 28300 / 46916 |         incomplete | 133980 / 150706 |      982.5 |        315.1 |

In the initial 500-wide controls, both direct runs completed. Iroh returned 14
complete responses on Ollama (32 timeouts, 374 internal errors and 80
unavailable) and 113 on llama.cpp (110 timeouts, 271 internal errors, three busy
and three unavailable). All requests reached the engine. No rate rejection was
recorded. Neither failure supplied settlement evidence. At measurement end, the
earlier buyer and seller reported the following atomic amounts.

| Engine    | Buyer approved | Seller approved | Buyer held | Seller held |
| --------- | -------------: | --------------: | ---------: | ----------: |
| Ollama    |         374864 |          374864 |      42440 |      114736 |
| llama.cpp |         483352 |          483104 |        192 |         824 |

At 128 the new median for both first text and completion was lower on each
engine. Host load changed. Even the direct p95 for completion fell from 15,477
to 10,084 ms on Ollama and from 11,918 to 10,673 ms on llama.cpp. The direct
Ollama 500-wide control completed twice under the original deadlines with p95 of
45,732 and 36,767 ms. Its earlier 84 generic failures remain unattributed. The
two llama.cpp controls had p95 of 46,666 and 46,916 ms. There were 32 model
slots throughout. Peak concurrent adapter calls include requests waiting on the
model server.

For every complete run, verify the channel ID, generation count, both cumulative
totals and zero on both reservation gauges. Verify the transfer and refund
separately. The low-width and 128-wide deposits closed for 80,264 / 919,736 and
131,064 / 868,936. At 128 and 500 the
[per-request observer](../tests/lab/channel-burst-proof.ts) matches the
individual buyer signatures, seller acceptances and buyer acknowledgments to the
actual port results, then compares both sums to the journals. For a failure
retain only grouped outcomes, safe stage codes and outstanding amounts. An
unfinished operation is uncertain. No inferred release can substitute for a
verified one.

Both new uninstrumented 500-wide bursts completed. All 500 request IDs on each
engine had a terminal checkpoint and a matching 1,016 signed, accepted and
acknowledged. Both transfers were 509,016 with 490,984 refunded and no holds.
The peak was 457 adapter calls on Ollama and 427 on llama.cpp. Compared with the
earlier completed series E, llama.cpp improved both medians (52,983 to 52,346 ms
first and 146,182 to 133,980 ms complete). Ollama regressed (50,496 to 60,087 ms
and 145,128 to 166,657 ms). Differences in load prevent attributing those
changes to the journal.

### Repeating 500-wide bursts in both orders

Run the two immediate 500-wide comparisons without the profiler on the updated
version, then the prior version, then the updated version again. Isolate the
checkouts and local validator homes. Keep storage, the workload, the automatic
64-token first target and deadlines the same. Each successful row represents a
different channel with 500 complete replies plus one billed warm-up. The columns
show p50 / p95 in ms. Keep both new measurements even if they move in different
directions.

```sh
node --import tsx --test --test-concurrency=1 --test-reporter=tap --test-name-pattern='C03 immediate 500 direct' tests/lab/channel-benchmark.ts
```

| Engine    | Run      |  Direct first |    Iroh first |  Direct total |      Iroh total | Iroh t/s | Peak adapter |
| --------- | -------- | ------------: | ------------: | ------------: | --------------: | -------: | -----------: |
| Ollama    | New 1    | 20046 / 37577 | 55421 / 91062 | 22699 / 39905 | 136070 / 154230 |    307.7 |          469 |
| Ollama    | Previous | 16882 / 33229 | 48226 / 87701 | 19168 / 35532 | 136490 / 155201 |    305.8 |          428 |
| Ollama    | New 2    | 18338 / 35690 | 49068 / 86438 | 20744 / 38062 | 130895 / 147306 |    322.2 |          423 |
| llama.cpp | New 1    | 24628 / 44022 | 60582 / 93887 | 27555 / 46384 | 143284 / 162366 |    291.9 |          427 |
| llama.cpp | Previous | 23888 / 43182 | 54767 / 97168 | 26702 / 45578 | 151682 / 170082 |    279.4 |          426 |
| llama.cpp | New 2    | 23584 / 42845 | 54782 / 92239 | 26619 / 45203 | 138696 / 155767 |      305 |          424 |

In the first pair, the updated version had a slower median first text on both
engines. Median completion fell 420 ms on Ollama and 8,398 ms on llama.cpp. The
direct controls also ran faster on the previous version's host interval. Keep
the incomplete first comparison and the historical series E separate.

Compared with the middle measurement, New 2 lowered first-text p95 by 1,263 ms
on Ollama and 4,929 ms on llama.cpp. Median completion fell by 5,595 and 12,986
ms. Median first text increased by 842 and 15 ms respectively. The latter
differences are within the observed variation. Neither direction of the
comparison demonstrates a repeatable median first-text improvement at 500.
Compression alone left H64 partial. The following measurements share the burst
dispatch origin. Hold columns show the last successful reservation. Start,
engine text and buyer text are separate medians in ms. Do not subtract
independent medians to infer a single request's wait.

| Engine    | Run      | Last buyer hold | Last seller hold | Adapter start | Engine text | Verified buyer text |
| --------- | -------- | --------------: | ---------------: | ------------: | ----------: | ------------------: |
| Ollama    | New 1    |           13557 |            25250 |         19862 |       30285 |               55421 |
| Ollama    | Previous |           10055 |            23790 |         15924 |       23365 |               48226 |
| Ollama    | New 2    |           10989 |            25675 |         17408 |       24253 |               49068 |
| llama.cpp | New 1    |           10359 |            28683 |         17333 |       25778 |               60582 |
| llama.cpp | Previous |           11163 |            27965 |         18551 |       25869 |               54767 |
| llama.cpp | New 2    |           11141 |            28528 |         18059 |       25627 |               54782 |

The last seller hold took longer on both engines in both new samples, even when
full completion improved. Before another storage change, time each request's
reservation and its wait from first engine fragment to verified text on a
dedicated host. Keep the existing signature, renewal and publication boundaries.
Do not drop the slower sample.

Across the two new full matrices (ordinary and instrumented) and both new wide
repeats, 4,824 timed calls completed on each of the direct and Iroh paths. The
16 Iroh channels also billed one warm-up each. The sum of their verified charges
was 4,917,440 and the sum of their refunds was 11,082,560 atomic test units. The
eight Iroh bursts of 500 had 4,000 individually confirmed terminal approvals.
They used eight separate deposits, including two profiled bursts. No burst had
500 model slots. Repeated cold and warm bursts on one deposit, the unchanged
default seller rate, real remote latency and vLLM at this load remain outside
these results.

### Snapshot costs after compression

Use the same six opt-in profiles as in
[the cost procedure](#where-channel-time-goes). All finished and reconciled.
Values cover both peers. MB is decimal. Sign and verify sums the nested Ed25519
calls. Encode is journal serialization. Prepare includes packing and
checksumming. The sync union covers file and directory sync waits. Timings
overlap and cannot be added to estimate savings.

| Engine    | Width | Approvals | Publishes | Logical MB | Written MB | Saved % | Sign + verify ms | Clone + validate ms | Encode ms | Prepare ms | Sync union ms | P2P ms |
| --------- | ----: | --------: | --------: | ---------: | ---------: | ------: | ---------------: | ------------------: | --------: | ---------: | ------------: | -----: |
| Ollama    |     1 |        40 |       220 |        2.0 |        2.0 |     0.0 |             13.3 |                71.9 |       4.4 |        0.6 |          2128 |   5990 |
| Ollama    |     2 |        48 |       264 |       5.07 |       2.22 |    56.3 |             12.4 |               118.4 |       8.5 |       30.3 |          2515 |   5123 |
| Ollama    |     8 |        32 |       176 |       5.18 |       1.35 |    74.0 |              7.9 |                97.1 |       7.9 |       27.8 |          1653 |   2260 |
| Ollama    |    16 |        64 |       352 |      14.66 |       3.32 |    77.3 |             20.0 |               252.8 |      21.3 |       66.8 |          3391 |   4820 |
| Ollama    |    32 |       128 |       704 |      46.15 |       9.09 |    80.3 |             30.6 |               642.9 |      59.1 |      153.8 |          6716 |   9418 |
| Ollama    |   128 |       512 |      2816 |     230.04 |      46.16 |    79.9 |            162.3 |              3204.0 |     305.6 |      783.0 |         27633 |  41312 |
| Ollama    |   500 |      1500 |      8500 |    2133.94 |      372.3 |    82.6 |            537.7 |             27811.8 |    3191.4 |     6830.2 |         86957 | 162220 |
| llama.cpp |     1 |        40 |       220 |        2.0 |        2.0 |     0.0 |             23.6 |                95.3 |       8.9 |        0.7 |          2092 |   6078 |
| llama.cpp |     2 |        48 |       264 |       5.07 |       2.21 |    56.4 |             16.2 |               158.5 |      11.7 |       31.3 |          2496 |   5617 |
| llama.cpp |     8 |        32 |       176 |       5.18 |       1.34 |    74.1 |              8.8 |               103.2 |       8.1 |       25.7 |          1678 |   2357 |
| llama.cpp |    16 |        64 |       352 |      14.66 |       3.32 |    77.4 |             26.3 |               263.6 |      22.3 |       61.6 |          3473 |   4999 |
| llama.cpp |    32 |       128 |       704 |      46.15 |       9.11 |    80.3 |             38.5 |               715.8 |      64.3 |      163.0 |          6642 |  10040 |
| llama.cpp |   128 |       512 |      2816 |     229.78 |      45.88 |    80.0 |            156.5 |              3149.1 |     298.6 |      717.2 |         27054 |  40270 |
| llama.cpp |   500 |      1500 |      8500 |    2104.83 |     368.46 |    82.5 |            456.6 |             25658.9 |    2897.0 |     6166.4 |         83569 | 151210 |

The 500-wide profiles each signed 1,500 approvals with 8,500 full publications,
file syncs and directory syncs. Compared with the earlier complete profiles,
copy and validation time fell from 47.56 to 27.81 s on Ollama and from 45.05 to
25.66 s on llama.cpp. Preparing the new format cost 6.83 and 6.17 s. The two new
bursts took 162.22 and 151.21 s. Signature and verification primitives took less
than 0.6 s in each burst. The sync wait still covered 86.96 and 83.57 s
respectively. The model server and validator also use this host. Production
throughput needs separate measurement on the intended storage and network.

The [storage decision](adr/0096-bounded-window-snapshots.md) keeps both logical
and physical record limits. Each approval still crosses all five durability
boundaries. [Restart tests](../tests/channel-compressed-journal.test.ts)
interrupt the buyer before and after each intent, voucher and acknowledgment
rename. On the seller they reopen a checkpoint and an accepted voucher, then
replay that same voucher and verify a single charge. The smaller total measures
data submitted to file writes. Disk allocation can differ and the sync count
stayed the same. Close and verify an open compressed window with a compatible
version before downgrading. Avoid changing signing runtimes based on these
measurements.

### Grouped holds and first-prefix scheduling

Use the
[immediate 500-wide procedure](#repeating-500-wide-bursts-in-both-orders)
without profiling. Compare on the same machine and local volume with identical
engine slots, token counts, journal limits, rate override and timeouts. Each
burst uses one warm Iroh channel, the automatic first target of 64, 31 input and
96 output tokens per request. Use a new validator and deposit for each engine
and burst. Check all request IDs and signed amounts on both peers, no remaining
holds and the finalized charge and refund before using latency results. Direct
controls precede Iroh. Report p50 / p95 in ms since dispatch. The last column
shows the last successful buyer / seller hold in ms. Peak means overlapping
adapter calls. The engines have 32 execution slots.

The control uses compression with separate publications for each hold. The
grouped version publishes at most 16 adjacent holds together per peer. The final
version also serves at most two ready first prefixes before the oldest waiting
continuation. Neither change preempts an exchange or changes the five durable
steps for an approval. See
[group publication](adr/0096-bounded-window-snapshots.md) and
[writer ordering](adr/0108-interleaved-block-approvals.md).

**Before the beta 20 return.** The first loaded control completed all direct
Ollama calls and 232 of 500 via Iroh (21 timeouts, 246 internal errors and one
busy refusal). For llama.cpp the direct path had 116 engine timeouts and Iroh
did not run. The next control completed on both engines. In the first grouped
attempt Ollama completed the direct calls, then quote signing failed before Iroh
dispatch. The llama.cpp half completed with medians of 65,058 ms to first text
and 150,946 ms to finish. The
[clock regression](../tests/lab/channel-benchmark.test.ts) reproduces a quote
lasting one millisecond too long when the clock advances between reads. Derive
expiration from each exact issue time on both checkouts. Keep the real 30-second
limit. Expiry during admission is a separate case.

The prior row precedes that clock correction. Read the remaining rows in
execution order. Grouping consistently reduced time to the last hold but the
first-text improvements varied. The first fair run improved both medians against
control A. Against control B its llama.cpp completion median was 2,238 ms
higher. An application restart interrupted the next repetition before a complete
direct control. Exclude that attempt. Retain all completed rows and the earlier
failures separately from the beta 20 comparison.

| Engine    | Run        |  Direct first |     Iroh first |  Direct total |      Iroh total | Peak adapter |    Last holds |
| --------- | ---------- | ------------: | -------------: | ------------: | --------------: | -----------: | ------------: |
| Ollama    | prior      | 27304 / 52040 | 66036 / 107089 | 30931 / 55351 | 150903 / 168821 |          435 | 14016 / 32153 |
| llama.cpp | prior      | 30671 / 55833 | 81031 / 122579 | 34239 / 59520 | 173556 / 192893 |          454 | 21270 / 44357 |
| Ollama    | group1     | 18228 / 36371 |  43266 / 76180 | 20897 / 38925 | 116120 / 133288 |          483 |   3822 / 7454 |
| llama.cpp | group1     | 23824 / 43335 |  54378 / 87704 | 26818 / 45725 | 131483 / 149255 |          499 |   3707 / 6241 |
| Ollama    | controlA   | 16943 / 33454 |  44985 / 81539 | 19248 / 35757 | 123971 / 140210 |          417 |  9810 / 23822 |
| llama.cpp | controlA   | 23804 / 42932 |  51752 / 98760 | 26637 / 45301 | 153689 / 175836 |          420 | 11717 / 27304 |
| Ollama    | group2     | 18508 / 36950 |  56989 / 91318 | 20933 / 39606 | 150137 / 169761 |          468 |  5536 / 12373 |
| llama.cpp | group2     | 25405 / 47527 | 64683 / 103966 | 28382 / 50461 | 151631 / 168712 |          499 |   3907 / 6641 |
| Ollama    | first fair | 17121 / 33731 |  43271 / 71913 | 19451 / 36106 | 120953 / 139658 |          499 |   3653 / 5812 |
| llama.cpp | first fair | 23499 / 41847 |  46867 / 80803 | 26144 / 44201 | 139805 / 158819 |          499 |   3671 / 5960 |
| Ollama    | controlB   | 16989 / 33605 |  55266 / 91805 | 19318 / 35949 | 136180 / 153048 |          427 | 11100 / 30843 |
| llama.cpp | controlB   | 23767 / 43036 |  55474 / 91474 | 26650 / 45390 | 137567 / 156450 |          422 | 11738 / 29815 |

**After integrating beta 20.** Run the same single-burst command separately for
each engine pair on the same machine. The two controls restore individual hold
publications, FIFO checkpoint order and full mutable drafts. They retain the
same beta 20 product code outside these changes, including compression, the
offer clock correction, engine capacity, deadlines and distribution evidence.
The fair runs add grouped holds and the two-to-one ordering rule. The immutable
runs also isolate a single mutable request in each checkpoint. In each series
run the candidate, then the control, then the candidate again. Start the next
run only after the previous engines and validator have stopped. Use the direct
columns to assess host variability. Do not subtract medians from different
requests to estimate protocol costs.

```sh
node --import tsx --test --test-concurrency=1 --test-reporter=tap --test-name-pattern='C03 immediate 500 direct' tests/lab/channel-benchmark.ts
```

| Engine    | Run         |  Direct first |    Iroh first |  Direct total |      Iroh total | Peak adapter |    Last holds |
| --------- | ----------- | ------------: | ------------: | ------------: | --------------: | -----------: | ------------: |
| Ollama    | fair A      | 17021 / 33680 | 45842 / 77438 | 19363 / 36137 | 127163 / 145952 |          483 |   3975 / 7934 |
| llama.cpp | fair A      | 25240 / 46459 | 53811 / 85196 | 28572 / 49118 | 132271 / 148941 |          499 |   4071 / 6519 |
| Ollama    | control 1   | 17366 / 34255 | 45810 / 82842 | 19734 / 36661 | 124257 / 141802 |          417 | 10061 / 24346 |
| llama.cpp | control 1   | 22349 / 41432 | 49508 / 86215 | 25088 / 43806 | 128234 / 146707 |          418 |  9990 / 25780 |
| Ollama    | fair B      | 17349 / 34171 | 37759 / 66564 | 19719 / 36527 | 113256 / 129598 |          483 |   3682 / 7372 |
| llama.cpp | fair B      | 23136 / 42387 | 45045 / 73975 | 26086 / 44778 | 119540 / 136982 |          499 |   3673 / 6182 |
| Ollama    | immutable A | 17074 / 33905 | 33878 / 59086 | 19492 / 36253 |  98614 / 114978 |          490 |   3681 / 7426 |
| llama.cpp | immutable A | 22932 / 42427 | 41292 / 66268 | 25895 / 44826 | 104395 / 120445 |          499 |   3597 / 6166 |
| Ollama    | control 2   | 17077 / 33782 | 45934 / 83149 | 19418 / 36148 | 124008 / 140317 |          419 | 10059 / 23889 |
| llama.cpp | control 2   | 23094 / 42551 | 49113 / 86235 | 25945 / 44939 | 125418 / 143483 |          420 | 10048 / 25454 |
| Ollama    | immutable B | 17085 / 33796 | 34161 / 59814 | 19419 / 36177 | 103930 / 122679 |          487 |   3716 / 7269 |
| llama.cpp | immutable B | 23430 / 42680 | 44575 / 70345 | 26160 / 45050 | 110343 / 126338 |          499 |   3860 / 6525 |

The first fair run ended admission much earlier on both peers. Against control
1, the last seller hold fell from 24,346 to 7,934 ms on Ollama and from 25,780
to 6,519 ms on llama.cpp. Completion medians were still 2,906 and 4,037 ms
higher, respectively. Both improved in fair B. Faster admission alone therefore
did not establish a repeatable end-to-end gain.

In the [copy test](../tests/channel-block-copies.test.ts), the five transitions
of a clean approval each deep-copied every sibling. The new test first observed
five such copies where it required zero. A private draft now copies the two
indexes and isolates the active row. Reuse requires the exact immutable sibling
in the preceding validated map at the same key. The full consistency check,
logical size limit, signature order and independent durable transitions still
apply. A newly opened journal has no preceding in-memory copy. An invalid
cumulative amount on either side must preserve both balances and allow the two
streams to finish at exactly 60 units with zero held.

Both immutable runs reduced first-text and completion medians and p95 on each
engine against the intervening control. The same direction holds against
control 1. The ranges below compare the two individual bursts with control 2,
using unrounded milliseconds. Lower is better. Each direct burst had 500
complete answers. Each Iroh burst reconciled all 500 IDs plus one warm-up on one
deposit, 509,016 charged and 490,984 refunded out of 1,000,000 test units.
Neither peer retained a hold.

| Engine    | First p50 reduction | Total p50 reduction | First p95 reduction | Total p95 reduction |
| --------- | ------------------: | ------------------: | ------------------: | ------------------: |
| Ollama    |          25.6–26.2% |          16.2–20.5% |          28.1–28.9% |          12.6–18.1% |
| llama.cpp |           9.2–15.9% |          12.0–16.8% |          18.4–23.2% |          11.9–16.1% |

The first-text p50 of the direct calls was 17,077 ms on Ollama and 23,094 ms on
llama.cpp in control 2. It was 17,074–17,085 and 22,932–23,430 ms respectively
in the immutable runs. The Iroh path remains slower than direct inference. This
comparison measures the combined changes on one host with a warm channel, a
fresh deposit per burst and 32 engine slots. It neither estimates individual
savings per change nor verifies repeated cold and warm bursts on the same
deposit. Keep C03 partial.

**Separate cost profile of the immutable version.** Repeat the same command with
`tests/lab/channel-cost.ts` in place of `tests/lab/channel-benchmark.ts`. Keep
instrumentation out of the latency comparison. Both engines returned 500
complete direct responses and 500 complete Iroh responses. Both channels matched
the unprofiled settlement exactly. Counts below sum both peers in each burst and
exclude the paid warm-up.

| Engine    | Hold publications | Validations | Signatures | Voucher verifications | File syncs | Directory syncs | Logical MiB | Written MiB |
| --------- | ----------------: | ----------: | ---------: | --------------------: | ---------: | --------------: | ----------: | ----------: |
| Ollama    |                69 |       8,500 |      1,500 |                 1,500 |      7,569 |           7,569 |    1,956.25 |      339.37 |
| llama.cpp |                67 |       8,500 |      1,500 |                 1,500 |      7,567 |           7,567 |    1,948.53 |      337.16 |

Each peer still checked 500 reservation budgets. For 1,500 approvals, five
separate durable steps give 7,500 publications plus the grouped holds. The same
counts apply to serialization, preparation, writes and renames. Require one
signature and one signature verification per voucher. The
[profiler assertions](../tests/lab/channel-cost-samples.ts) check those
relationships directly. Times below are in milliseconds. The last two columns
use elapsed wall time. For sync time take the union of file and directory sync
intervals. Phases can overlap.

| Engine    | Cloning | Validation | Serialization | Preparation | Signing | Verification | Sync union |     Burst |
| --------- | ------: | ---------: | ------------: | ----------: | ------: | -----------: | ---------: | --------: |
| Ollama    | 1,145.3 |    6,660.9 |       2,961.0 |     5,919.9 |   275.7 |      2,767.1 |   72,189.3 | 114,771.8 |
| llama.cpp | 1,232.1 |    6,985.2 |       2,895.9 |     5,835.3 |   367.4 |      3,140.3 |   73,421.3 | 121,752.0 |

Signing and verification include work outside the primitive. The signing
primitive took 141.3 and 224.5 ms in aggregate, and the corresponding
verification primitive took 267.8 and 320.2 ms. A faster signature routine alone
would leave the dominant sync intervals in place. Keep durability unchanged when
evaluating future storage work.

**Recovery on the final implementation.** Run the following as a single sequence
with independent temporary test homes and the same local validator
prerequisites. Keep the original channel through each individual restart.

```sh
node --import tsx --test --test-concurrency=1 --test-reporter=tap tests/lab/channel-approval-cohort.ts tests/lab/channel-approval-recovery.ts tests/lab/channel-refused-siblings.ts tests/lab/channel-distribution.ts
```

All 14 checks passed with no skips or cancellations. The two 500-hold
reconstructions each settled 506,648 and returned 493,352 after a missing
terminal. Review took 1,016 ms on the local validator and 992 ms on LiteSVM. The
ten native cuts matched the
[restart table](#request-level-interruption-and-restart), including the
previously timed-out llama.cpp close. Both distribution schedules charged
180,000, delivered 173,088 to the seller and 6,912 to the treasury, and returned
820,000. The controlled 500-hold interruption uses synthetic inference. The
real-engine interruption tests use smaller cohorts. The separate unprofiled
500-request runs measure real inference without injected interruptions. No real
balance was used.

### Original baseline before separate admission

These observations predate the funded frame budget and shorter first checkpoint.
The baseline used default request rates with manually widened stream slots.
Preserve the failures for comparison with the new profiles.

The following local observations use milliseconds for latency. They are
comparison points for the
[C03 acceptance case](channel-acceptance.md#concurrency-and-cancellation), not
release thresholds. In the immediate table, direct and Iroh count complete
responses in one burst. At widths one and two, use the first two rows per engine
of the two-worker table below. No client waits for a free worker there.

| Engine    | Offered | Direct | Iroh | RPC admission limits | Direct TTFT p50 / p95 | Direct total p50 / p95 | Direct tok/s |
| --------- | ------: | -----: | ---: | -------------------: | --------------------: | ---------------------: | -----------: |
| Ollama    |       8 |      8 |    4 |                    5 |               96 / 97 |              934 / 934 |        821.9 |
| Ollama    |      16 |     16 |    4 |                   12 |             165 / 200 |            1435 / 1483 |         1036 |
| Ollama    |      32 |     32 |    4 |                   28 |             243 / 247 |            2639 / 2641 |       1163.1 |
| llama.cpp |       8 |      8 |    4 |                    5 |               90 / 91 |            1016 / 1017 |        755.4 |
| llama.cpp |      16 |     16 |    4 |                   12 |             142 / 144 |            1506 / 1508 |       1018.9 |
| llama.cpp |      32 |     32 |    4 |                   28 |             304 / 310 |            2794 / 2799 |       1097.4 |

All six larger immediate bursts failed on Iroh. Four requests per burst reached
the engine. Each journal showed 5,080 approved units, comprising one warm-up
plus four answers at 1,016 each, and zero remaining reservations. Those tests
stop before closing the channel. Agreement there establishes off-chain state
only. No complete Iroh latency or throughput estimate is available for those
bursts.

The [buyer session](../packages/node/src/batch-buyer-execution.ts) checks
preparation, reopens the existing deposit and requests execution. Each operation
uses a stream. The [Iroh server](../packages/transport-iroh/src/iroh-server.ts)
applies [query admission](../packages/transport-iroh/src/batch-admission.ts) to
each stream. The original [peer budget](../packages/core/src/constants.ts)
started at ten operations and refilled at five per second. While waiting for
tokens, each operation kept its
[admission lease](../packages/core/src/control-admission.ts). The fifth
concurrent lease for the peer could fail before the wait loop runs. The RPC
column counts these limit errors, including recovery operations. One inference
can account for multiple errors. This is a separate limit from the seller's
inference slots. Preserve admission limits and the original deadlines when
testing a fix.

### Original client queue measurements

TTFT and total columns show p50 / p95 in milliseconds. The queue column measures
elapsed time from burst launch to buyer dispatch. The direct adapter always
receives the full burst. Above the client limit the difference includes
deliberate serialization. Do not interpret the difference as isolated network,
payment or engine cost.

**Two buyer calls in flight**

| Engine    | Offered | Direct TTFT |    Iroh TTFT | Direct total |   Iroh total | Direct tok/s | Iroh tok/s | Queue p50 |
| --------- | ------: | ----------: | -----------: | -----------: | -----------: | -----------: | ---------: | --------: |
| Ollama    |       1 |     14 / 20 |    450 / 696 |    482 / 706 |    704 / 923 |        190.8 |      132.6 |         0 |
| Ollama    |       2 |     14 / 30 |    471 / 532 |    522 / 533 |    763 / 825 |        364.8 |      236.3 |         0 |
| Ollama    |       8 |     30 / 64 |  2164 / 4348 |    830 / 888 |  2467 / 4493 |        899.5 |      183.5 |      1248 |
| Ollama    |      16 |     48 / 90 |  4306 / 8766 |  1274 / 1434 |  4572 / 8950 |       1134.3 |      170.9 |      3593 |
| Ollama    |      32 |    84 / 177 | 9701 / 17682 |  2388 / 2484 | 9963 / 17884 |       1261.1 |      165.5 |      8528 |
| llama.cpp |       1 |      6 / 11 |    377 / 399 |    399 / 445 |    573 / 588 |        233.5 |      169.9 |         0 |
| llama.cpp |       2 |     11 / 24 |    516 / 582 |    580 / 603 |    833 / 893 |        329.7 |      218.9 |         0 |
| llama.cpp |       8 |     18 / 58 |  2163 / 4543 |    815 / 851 |  2443 / 4735 |          937 |        186 |      1242 |
| llama.cpp |      16 |     41 / 74 |  4310 / 8944 |  1256 / 1278 |  4548 / 9104 |       1212.2 |      171.8 |      3069 |
| llama.cpp |      32 |    63 / 113 | 8928 / 17638 |  2366 / 2397 | 9073 / 17835 |       1290.1 |      165.7 |      7821 |

**Four buyer calls in flight**

| Engine    | Offered | Direct TTFT |    Iroh TTFT | Direct total |   Iroh total | Direct tok/s | Iroh tok/s | Queue p50 |
| --------- | ------: | ----------: | -----------: | -----------: | -----------: | -----------: | ---------: | --------: |
| Ollama    |       1 |     13 / 23 |    463 / 510 |    473 / 637 |    689 / 849 |        193.1 |      135.6 |         0 |
| Ollama    |       2 |     20 / 36 |    621 / 727 |    589 / 789 |   962 / 1117 |        302.1 |        191 |         0 |
| Ollama    |       8 |     32 / 81 |  2363 / 4350 |  1002 / 1159 |  2702 / 4544 |        743.7 |      180.9 |         1 |
| Ollama    |      16 |    65 / 119 |  4093 / 9125 |  1376 / 1806 | 4274 / 10224 |        963.1 |      163.1 |      1905 |
| llama.cpp |       1 |     11 / 32 |    419 / 495 |    431 / 595 |    633 / 677 |        213.5 |      153.1 |         0 |
| llama.cpp |       2 |     13 / 23 |   642 / 1002 |    675 / 734 |  1048 / 1389 |        281.4 |      172.3 |         0 |
| llama.cpp |       8 |     21 / 79 |  2336 / 4404 |   954 / 1084 |  2758 / 4628 |        786.4 |      181.2 |         1 |
| llama.cpp |      16 |     42 / 95 |  4354 / 9110 |  1560 / 1764 |  4649 / 9363 |        924.2 |      169.5 |      3237 |
| llama.cpp |      32 |    88 / 163 | 9198 / 17686 |  2828 / 3308 | 9414 / 17924 |       1000.7 |        165 |      7074 |

The four-worker Ollama run at 32 stopped after 28 complete answers and one
failure. Three jobs were never dispatched. Both reservations were zero at the
stop. A successful smaller burst or a queued comparison cannot close H55.

Both two-worker schedules and the four-worker llama.cpp schedule closed and
reconciled. Each had 150 measured answers and one paid warm-up. The signed total
was 153,416 local units and the verified refund was 846,584 of the 1,000,000
deposited. In these ten configurations initial local funding took 446 to 1123
ms. This timing excludes any remote network or public chain.

### Original first text on a warm channel

At width one the two-worker schedule has no wait for another buyer call. The
following medians are milliseconds from dispatch, except for token counts.

| Engine    | Direct first text | Seller adapter start | Seller first text | Buyer first text | First chunk tokens |
| --------- | ----------------: | -------------------: | ----------------: | ---------------: | -----------------: |
| Ollama    |                14 |                   52 |                68 |              450 |                 65 |
| llama.cpp |                 6 |                   34 |                40 |              377 |                 65 |

Both engines produced text well before the buyer saw it. The original signed
checkpoint targeted 64 tokens and the buyer received a median first fragment
of 65. The observations do not isolate the cost of buffering from signing,
journal writes, transport and other checks. The
[funded launch comparison](#funded-launch-comparison) above varies the first
target while keeping the admission policy fixed.

## One channel with resident engines

Follow [local validator setup](#local-validator-and-real-inference). Set
`GYBLOS_LAB_TOKEN` to the pinned token program and `GYBLOS_LAB_GGUF` to Qwen2.5
0.5B. Use a local llama.cpp build with processing metrics and leave loopback
ports 18550 and 18551 available. The largest width uses two replicas of 250
because the tested build supports up to 256 sequences per process. Allow enough
descriptors for every connection. Run widths serially with fresh temporary
homes. The validator and model servers run only on loopback.

```sh
(
  set -eu
  : "${GYBLOS_LAB_TOKEN:?Set the local SPL token program}"
  : "${GYBLOS_LAB_GGUF:?Set the local model file}"
  scratch=$(mktemp -d)
  trap 'rm -rf -- "$scratch"' EXIT
  export TMPDIR="$scratch" GYBLOS_HOME="$scratch/home" GYBLOS_LAB_HOME="$scratch/lab"
  node --import tsx --test --test-concurrency=1 tests/session-pool-burst.test.ts tests/lab/channel-resident-proof.test.ts || exit 1
  for width in 2 8 16 32 128 500
  do
    GYBLOS_TEST_WIDTH="$width" node --import tsx --test --test-concurrency=1 --test-reporter=tap tests/lab/channel-resident.ts || exit 1
  done
)
```

### Cold and warm resident bursts

For each width, [the resident test](../tests/lab/channel-resident.ts) runs once
at normal disk speed and once with 5 ms added before each atomic rename of
either payment journal. The
[pool fixture](../tests/lab/channel-resident-pool.ts) leaves both file and
directory syncs intact. Count successful publications on each peer. Check that
all rows identify `iroh-validator`. Without the token program the fixture offers
a separate `tcp-synthetic` smoke test with simulated funds. Exclude those
results from the validator matrix.

Each pair uses one cold buyer pool, one signed window and one local deposit of
1,000,000 test units. Cold means the first simultaneous requests must open the
channel. The model servers and validator are already healthy. Warm means another
full burst using that exact funded channel. Do not wait for a new rate window
between bursts. Use new request IDs and live quote times throughout. The seller
has a predetermined channel expiry. The test policy uses the remaining lifetime
at the buyer's current clock reading. Quotes keep their separate 30-second
lifetime. Sample readiness before signing each burst.

Hold inference until all requests reach the model barrier with exactly 600 units
reserved per request. Send one additional fresh offer at the barrier and require
`BUSY` in each round. Release all generators together. Measure resident work by
summing concurrently polled llama.cpp processing gauges. Fail if either a peak
or even one answer is missing. The lab meters two input words and up to 64
output words at eight units per word. The underlying generation limit is 32
model tokens. Recount the delivered text and
[match terminal charges by request ID](../tests/lab/channel-resident-proof.test.ts).
Validate both journals, no outstanding holds, no uncertain pool entry, one buyer
creation and one deposit. After the second burst check the finalized
distribution and exact refund. This workload exercises payment concurrency. It
does not measure the production tokenizer or public inference prices.

All time columns are milliseconds. Admission runs from dispatch to the last
generator at the barrier. Margin is the smallest remaining offer lifetime when
seller reservation begins, before persistence. Completion percentiles include
the barrier and are measured from dispatch. Signing the offers, engine startup
and final on-chain distribution are outside those percentiles. Amounts are
cumulative within each pair. A dash means the channel stayed open.

| Width | Delay | Round | Admission | Margin | Peak | Completed |   p50 |   p95 |   p99 | Charged so far | Refund |
| ----: | ----: | ----- | --------: | -----: | ---: | --------: | ----: | ----: | ----: | -------------: | -----: |
|     2 |     0 | cold  |       644 |  29368 |    2 |         2 |   955 |  1021 |  1021 |            120 |      – |
|     2 |     0 | warm  |        86 |  29927 |    2 |         2 |   353 |   420 |   420 |            352 | 999648 |
|     2 |     5 | cold  |       690 |  29328 |    2 |         2 |  1143 |  1238 |  1238 |            456 |      – |
|     2 |     5 | warm  |       109 |  29909 |    2 |         2 |   381 |   476 |   476 |            536 | 999464 |
|     8 |     0 | cold  |       849 |  29165 |    8 |         8 |  1723 |  2049 |  2049 |           1008 |      – |
|     8 |     0 | warm  |       342 |  29672 |    8 |         8 |  1077 |  1384 |  1384 |           1720 | 998280 |
|     8 |     5 | cold  |       888 |  29133 |    8 |         8 |  1787 |  2267 |  2267 |            712 |      – |
|     8 |     5 | warm  |       269 |  29751 |    8 |         8 |  1254 |  1641 |  1641 |           1648 | 998352 |
|    16 |     0 | cold  |       965 |  29046 |   16 |        16 |  2082 |  2666 |  2666 |           1624 |      – |
|    16 |     0 | warm  |       422 |  29598 |   16 |        16 |  1473 |  2192 |  2192 |           3296 | 996704 |
|    16 |     5 | cold  |      1019 |  29009 |   16 |        16 |  2434 |  3416 |  3416 |           1504 |      – |
|    16 |     5 | warm  |       452 |  29581 |   16 |        16 |  1537 |  2609 |  2609 |           2792 | 997208 |
|    32 |     0 | cold  |      1546 |  28486 |   32 |        32 |  4691 |  5827 |  5895 |           3688 |      – |
|    32 |     0 | warm  |       803 |  29212 |   32 |        32 |  2890 |  4864 |  4978 |           6592 | 993408 |
|    32 |     5 | cold  |      1339 |  28682 |   32 |        32 |  4667 |  6826 |  6935 |           3280 |      – |
|    32 |     5 | warm  |      1190 |  28838 |   32 |        32 |  4317 |  6173 |  6278 |           6704 | 993296 |
|   128 |     0 | cold  |      3476 |  26535 |  128 |       128 | 11915 | 16432 | 16851 |          11040 |      – |
|   128 |     0 | warm  |      3791 |  26240 |  128 |       128 | 11238 | 15899 | 16310 |          22592 | 977408 |
|   128 |     5 | cold  |      4075 |  25942 |  128 |       128 | 14713 | 21998 | 22539 |          10192 |      – |
|   128 |     5 | warm  |      4286 |  25735 |  128 |       128 | 14677 | 22252 | 22805 |          22520 | 977480 |
|   500 |     0 | cold  |     16677 |  13303 |  500 |       500 | 50138 | 69281 | 70730 |          46320 |      – |
|   500 |     0 | warm  |     19787 |  10219 |  500 |       500 | 48971 | 68302 | 69825 |          90656 | 909344 |
|   500 |     5 | cold  |     17134 |  12871 |  500 |       500 | 60299 | 88432 | 91154 |          45912 |      – |
|   500 |     5 | warm  |     20837 |   9179 |  500 |       500 | 60528 | 88408 | 90848 |          91440 | 908560 |

All 24 bursts reached their target with 2,744 complete answers, as many
individually matched terminal approvals and 24 overflow denials. Twelve deposits
funded 250,848 units of consumption and returned 11,749,152. The earlier
synthetic run that stopped at 404 warm admissions lacked full settlement
evidence. Before this change a separate synthetic control completed both bursts
of 500 with admission times of 16,588 and 20,378 ms. Its timer started at
opening and approximated the clock in intervals. The new evidence uses fresh
clock reads from quote issuance and includes the real local settlement. These
are different setups. Do not infer a speedup between them.

The 500-wide delayed pair completed 2,417 buyer and 1,777 seller publications
cold, then 2,436 and 1,796 warm. At peak, 491 completed generations were waiting
for terminal acceptance. The largest JS heap sample across those two bursts was
about 690 MiB, including test instrumentation and excluding the engine
processes. The slowest delayed burst took 91,709 ms. A request can still be
within its admission deadline and spend much longer waiting for its final
signature. The buyer still serializes financial updates.

#### Repetitions at width 500

Repeat the two pairs with fresh deposits and live clocks. Keep the same quote
lifetime and record the worst remaining margin even when all calls succeed. The
first repetition reached a minimum of 5,509 ms with delayed storage.

| Width | Delay | Round | Admission | Margin | Peak | Completed |   p50 |    p95 |    p99 | Charged so far | Refund |
| ----: | ----: | ----- | --------: | -----: | ---: | --------: | ----: | -----: | -----: | -------------: | -----: |
|   500 |     0 | cold  |     17767 |  12256 |  500 |       500 | 59203 |  79397 |  81088 |          43928 |      – |
|   500 |     0 | warm  |     21551 |   8455 |  500 |       500 | 55675 |  78766 |  80405 |          91744 | 908256 |
|   500 |     5 | cold  |     18131 |  11849 |  500 |       500 | 66635 |  95331 |  97777 |          45464 |      – |
|   500 |     5 | warm  |     24536 |   5509 |  500 |       500 | 68716 | 102927 | 105551 |          94120 | 905880 |

The second repetition used the shared preparation limit for both queued and late
arrivals. The workload still submitted all 500 requests together. Each pair had
1,000 distinct approvals and ended with zero holds. The smaller of the two
minimum margins was 6,434 ms.

| Width | Delay | Round | Admission | Margin | Peak | Completed |   p50 |   p95 |   p99 | Charged so far | Refund |
| ----: | ----: | ----- | --------: | -----: | ---: | --------: | ----: | ----: | ----: | -------------: | -----: |
|   500 |     0 | cold  |     17736 |  12252 |  500 |       500 | 54332 | 74501 | 76084 |          44768 |      – |
|   500 |     0 | warm  |     21483 |   8527 |  500 |       500 | 52768 | 74247 | 76080 |          91120 | 908880 |
|   500 |     5 | cold  |     18108 |  11898 |  500 |       500 | 64801 | 93521 | 95920 |          44336 |      – |
|   500 |     5 | warm  |     23584 |   6434 |  500 |       500 | 65556 | 95136 | 97723 |          93696 | 906304 |

Across the matrix and both repetitions, 32 bursts completed 6,744 requests and
refused 32 additional requests at the buyer pool. The validator confirmed
621,528 test units distributed and 15,378,472 returned across 16 deposits. The
two extra repetitions used only width 500. All 12 bursts at that width reached
500 processing slots. Completion p95 ranged from 68,302 to 102,927 ms. These
measurements include the simultaneous release barrier. The
[rolling comparison](#h62-workload) separates time waiting for terminal approval
from time spent generating under sustained load. At peak 491 completed
generations were still awaiting approval even with the 64-token target.

Use the [late arrival regression](../tests/session-pool-burst.test.ts) to
exercise a different arrival pattern. With 18 signed slots, pause generation on
the first request and pause the next 16 before dispatch. Submit the last request
after the initial queue has drained. Verify a second seller can finish before
that last request starts preparing. Release the first seller and require all 18
answers on one deposit, with 1,440 units charged and zero holds.

#### Scope of the resident measurements

The lab supplies the offer fixture and bypasses external seller selection and
offer verification. The buyer pool executes the requests over Iroh. The seller
closes the channel and the validator checks the final buyer, seller and treasury
balances. The two journal snapshots precede closure. Buyer-side reconciliation
after closure requires a separate recovery check.

The lab configures the transport directly with a per-minute budget of
`max(120, 2 × (width + 1))`. That is 258 at width 128 and 1,002 at width 500.
The installed seller's file limit remains 120. Nothing in this proof raises that
limit, the seller's generation ceiling, HTTP key allowances or production
defaults. Track application throughput under H31. See
[the mixed workload and fault injections](#sustained-traffic-and-execution-failures)
for H62 and H63.

### Visibility after a lost opening response

```sh
node --import tsx --test tests/channel-recovery-faults.test.ts
node --import tsx --test tests/lab/channel-visibility.ts
```

R05 uses real elapsed delays and controlled chain visibility. Its quote clock is
fixed to isolate a lost deposit reply and a lost OPEN reply from renewal.
Measure both the cold and reused call. A timeout never releases the deposit.
Repeat the four-delay grid in five independent processes in sequence. For each
distribution of twenty cold or warm durations, sort ascending and take ranks 10,
19 and 20 for p50, p95 and p99. Also inspect each delay separately. The largest
sample is a local observation, not a production percentile.

## Before public activation

1. Test older clients against a separate legacy endpoint. Enforce the seller's
   aggregate compute limit across buyers and transports before dispatch. Retain
   existing block stream leases for existing clients.
2. Serialize all mutations affecting a snapshot around an outstanding ACK. Bind
   grouped lines to independently verified usage and channel generation. The
   500-stream harness stages reservations in SQLite and submits groups serially.
   It never holds 500 native adapter reservations. F05 separately exercises 500
   adapter holds without 500 simultaneous signed streams.
3. Persist dispatch evidence, user credit holds and bilateral recovery across
   arbitrary crash points. Preserve ADR 0050 on uncertain payment. Never infer a
   zero charge solely from a dropped stream.
4. Validate remote cancellation through the shipped client, failure after
   partial delivery, multi-host backpressure and metering with each supported
   engine before exposing the profile or enabling real funds.
