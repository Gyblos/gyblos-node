# Tests

Offline regression suites for the product, the lab and the repository tooling,
plus opt-in acceptance runs that compose real processes over native transport.

## Commands

| Command             | Runs                                                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm check`        | Typecheck, Worker dry-run bundles, lint (including tooling tests), product, standalone package and lab tests, then docs build/export validation. |
| `pnpm test`         | Product suites `tests/*.test.ts` and standalone package tests `packages/*/test/**/*.test.ts`.                                                    |
| `pnpm test:lab`     | Lab suites `tests/lab/**/*.test.ts`.                                                                                                             |
| `pnpm test:all`     | Product, standalone package and lab tests.                                                                                                       |
| `pnpm tooling:test` | Tests of the boundary checker and lint rules, `tooling/**/*.test.ts`.                                                                            |

The product, lab and combined suites run twice the machine's available
parallelism, with a minimum of four workers and a maximum of eight. The cap
limits contention between native transports, browsers and CLI subprocesses.

Run one file, or only the tests in it whose name matches `PATTERN`:

```sh
node --import tsx --test tests/iroh-transport.test.ts
node --import tsx --test --test-name-pattern "PATTERN" tests/iroh-transport.test.ts
```

Report passed, failed, cancelled and skipped counts for product, lab and tooling
tests separately.

## Linux CI shards

Linux CI distributes the product and lab suites by historical duration. The
workflow discovers files from the suite globs on each run. Within each suite, it
assigns heavier files first to the shard with the lowest estimated load, and
each shard starts its heaviest file first. After scheduling the measured files,
new paths use the middle observed weight for their suite; a product file without
a weight falls back to that middle weight silently. Deleted paths drop out
automatically. The weights in `tooling/ci-shard-durations.json` are per-file
wall times in nanoseconds on a 4 vCPU machine of the CI runner class: one
process per file at concurrency 1, median of two passes, including startup,
since individual test cases can overlap. A file that cannot pass in that setup
keeps the lifetime observed in a green run. Every lab test file needs a weight:
`pnpm tooling:test` fails when one is missing.

A case that runs the real commands (`tests/lab/cli-e2e-*.test.ts`) must finish
on CI in under half of its `timeout`: 90 seconds for `CLI_E2E.caseMs`. Each
command is a new process that takes 3 to 4 seconds on a busy runner, so a case
that runs about 20 of them is already too long. Check the time in the `lab` job
log of the pull request. When a case is over half, split it into one case per
cause, each with its own host and all of its checks. Do not raise the limit.

Every wait needs its own limit that fails with a message, such as `cliE2eUntil`.
When a case passes its `timeout`, its `finally` does not run while a wait is
still pending, so the child processes stay and the file runs until CI cancels
the group. Lint rejects one form: a `while` loop whose only step awaits `delay`,
`sleep`, `setTimeout` or `setImmediate`, with no clock and no signal.

## Layout

Node finds test files by glob; there is no allowlist. Every case is a top-level
`void test(...)` in a `*.test.ts` file.

- `tests/*.test.ts` exercise product packages and apps through their public
  entries. They never import `@gyblos/lab-harness` or `lab/`.
- `tests/lab/` covers lab code (the gate harness, the standalone lab
  facilitator, the exact scheme, journals, lab tools and entrypoints), the
  acceptance runs below and the opt-in identity integration.
- `tests/support/` holds fixtures, fakes, fault catalogs and helpers, never test
  cases. Both suites may import it. Contract suites that every plugin of a port
  must pass live there as `*-contract.ts`, run by one `tests/*.test.ts` per
  plugin.
- A standalone package (see [AGENTS.md](../AGENTS.md)) keeps its tests in
  `packages/<name>/test/` so they leave the monorepo with it; they import only
  that package.
- `tooling/**/*.test.ts` test the repository tooling, not the product, and are
  counted separately.

## Writing a test

Read [TESTS.md](../TESTS.md) first: it says what deserves a test, what to avoid
and how to review existing ones. The points below are specific to this
repository.

- Import packages by name through their public `exports`, never by a relative
  path into another package.
- Run in a temporary directory, and set `GYBLOS_HOME` or `GYBLOS_LAB_HOME`
  inside it when the code touches local data. Never read a real `.local/`.
- Use synthetic inputs, ephemeral unfunded signers and fakes from
  `tests/support/`. A behavior fix starts with a failing test.
- Golden vectors in `packages/protocol/vectors/` protect signing domains,
  canonical bytes and error codes. Add new vectors for a new version; never
  change the bytes of an existing one.

### Property suites

`tests/batch-pool-invariants.test.ts` is a model-based
[`fast-check`](https://fast-check.dev) suite: generated command sequences drive
the real buyer pool over the loopback and assert the payment-channel invariants
after every command. `fast-check` stays a root development dependency. Run one
sequence budget with `GYBLOS_INVARIANTS_RUNS`, replay a reported failure with
`GYBLOS_INVARIANTS_SEED`, and use `pnpm invariants:deep` for a longer sweep
outside the merge gate. The invariant list and the command table are in
[Buyer channel pool invariants](../docs/payment-pool-invariants.md).

## What the suites need

No funded wallet, Ollama, Docker, Python, devnet funds or network. The suites
use synthetic inputs, ephemeral unfunded signers, mocked RPC and temporary
files. Paid-call cases spawn the real CLI with stubbed payment ports and assert
that no RPC is made. Legacy-layout cases create synthetic paths in a temporary
directory and never read a real `.local/`.

## Native skips

Iroh transport cases need the pinned native binding and IPv6 loopback `[::1]`.
The helpers probe both first: a missing binding or a known IPv6 error skips the
case with a reason, and any other error fails the suite. The egress case that
pauses a child with `SIGSTOP` and the lock ownership and FIFO cases skip outside
macOS and Linux. The discovery index `sqlite-d1` cases skip where `node:sqlite`
is missing. A skipped case proves nothing on that host.

Native admission tests hold the incomplete client stream until explicit cleanup
and wait for the server's real `acceptBi` result before opening a competing
connection, because client handshake or write completion alone doesn't prove
server admission. `control-admission-order.test.ts` controls native completion
order to check this barrier for the data and control ALPNs, with no product
hook, fixed sleep, enlarged timeout or retry.

## Opt-in identity integration

`GYBLOS_IDENTITY_INTEGRATION=1 pnpm test:lab` starts a throwaway
`solana-test-validator` on loopback ports 18000-19999 and clones the 8004
program and registry accounts read-only from public devnet. Its ledger stays in
the ignored lab home (`.local/lab/identity-validator/` by default). Without the
binary, or when devnet is unreachable, the four cases skip with a reason.

## Single-slot migration

`tests/lab/cli-e2e-pool-migration.test.ts` and
`tests/lab/cli-e2e-slow-chain-single-slot.test.ts` write single-slot buyer
journals with a develop-era buyer, then adopt them with the current one. Export
a commit from before the per-seller pool that already has the CLI end-to-end
harness (`git archive <commit> | tar -x -C <dir>`), run
`pnpm install --frozen-lockfile --offline` in `<dir>`, and set
`CLI_E2E_LEGACY_ROOT=<dir>`. Without it the cases skip locally. The Linux lab
job supplies the pinned single-slot revision
`a936f8403199fc1e317010b9b3bf75ca5d324aaf` and fails on any CLI E2E skip.

## CLI end-to-end cases on a slow chain

`CLI_E2E_SLOW_CHAIN=1` makes `tests/lab/cli-e2e-*.test.ts` cases start on a
synthetic chain where a transaction lands after 2 seconds, is final 13 seconds
later and every read takes 150 ms. A case that sets its own pace keeps it, and a
migration case that needs a finished channel from the old buyer prepares it on
the fast chain. The step, host and case time limits grow, and the first paid
answer uses the slow-chain latency budget; other fixed limits stay the same. CI
runs the files without it.

```sh
CLI_E2E_SLOW_CHAIN=1 node --import tsx --test tests/lab/cli-e2e-renewal.test.ts
```

## Fixtures policy

- `tests/fixtures/finalized-payment-pair.json`: selected public metadata of one
  real finalized deposit and claim pair. Current-account responses and mutated
  variants are labelled synthetic. Never add payment payloads, logs or
  credentials.
- `tests/fixtures/chain/devnet-*.json`: raw `getTransaction` answers of real
  devnet payment-channel transactions (open, settle_and_seal + distribute,
  reclaim), captured for the chain decoder tests. Public chain data only; never
  add keys, payment payloads beyond what the chain itself publishes, or
  credentials.
- `tests/fixtures/surplus-sweep-devnet.json`: selected public metadata of one
  real finalized devnet open and settle_and_seal + distribute pair whose
  recipient token accounts were missing, so the program treasury swept the
  settled charge including the indivisible dust atom. Curated from
  `tests/fixtures/chain/` raw devnet transactions; public chain data only.
- `tests/fixtures/identity-devnet-accounts.json`: two public registry accounts,
  captured by `lab/tools/identity-fixtures.ts`. `pnpm identity:fixtures`
  recaptures them from devnet with read-only RPC calls and overwrites the file.
- `tests/fixtures/qwen36-*`: pinned public Qwen3.6 tokenizer, chat-template and
  reference-count fixtures. The large tokenizer is zstd-compressed and its
  decompressed bytes must match the catalog hash. Vector metadata records the
  Hugging Face revision, artifact hashes and generator settings needed to audit
  or regenerate it; public model artifacts only.
- `tests/fixtures/qwen4-*` and `tests/fixtures/Qwen4-LICENSE`: pinned public
  Qwen4 compatibility tokenizer and chat template, with segments, renderings and
  token counts from the model's reference encoder.
- `tests/fixtures/deepseek-v41-*` and `tests/fixtures/DeepSeek-V41-LICENSE`:
  pinned public DeepSeek V4.1 Flash tokenizer, authoritative encoding reference
  and reference-count fixtures. The large tokenizer is zstd-compressed and its
  decompressed bytes must match the catalog hash. Vector metadata records the
  Hugging Face revision, artifact and reference hashes and generator settings
  needed to audit or regenerate it; public model artifacts only.
- `packages/protocol/vectors/public-discovery-v1.json`: synthetic keys and
  signatures only.
- Raw evidence, measurements and private notes stay out of Git. Keep manual or
  private probes outside the discovered test tree.

## Acceptance runs

Acceptance runs start real product processes with temporary homes, an in-process
discovery index, native loopback Iroh and synthetic engines and chain services.
They make no real payment and contact no deployed index, relay or RPC. Runs over
Iroh need the native binding; without it a test case is reported as skipped, and
a skip is never a successful acceptance.

| Run                                          | Command or file                                                                           | Details                                                                                                             |
| -------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Publication to signed quote                  | `pnpm --filter @gyblos/lab-harness acceptance:node-discovery`                             | [Lab acceptance runs](../lab/docs/node-discovery-acceptance.md)                                                     |
| Free inference, complete answer              | `pnpm --filter @gyblos/lab-harness acceptance:free`                                       | [Complete free inference](../lab/docs/node-discovery-acceptance.md#complete-free-inference-acceptance)              |
| Free streaming and cancellation              | `pnpm --filter @gyblos/lab-harness acceptance:free-stream`                                | [Free streaming](../lab/docs/node-discovery-acceptance.md#free-streaming-acceptance)                                |
| Read-only 8004 identity                      | `pnpm --filter @gyblos/lab-harness acceptance:identity`                                   | [Identity acceptance](../lab/docs/node-discovery-acceptance.md#complete-acceptance-with-read-only-8004-identity)    |
| Product startup to confirmed receipts        | `pnpm acceptance:receipts`                                                                | [Receipt acceptance](../lab/docs/node-discovery-acceptance.md#product-startup-through-private-receipt-confirmation) |
| Payment-channel program                      | `tests/lab/batch-session-native.test.ts`                                                  | [Payment-channel program acceptance](../lab/docs/paid-native-acceptance.md)                                         |
| Abrupt exit and journal recovery             | `tests/lab/batch-recovery-crash.test.ts`, `batch-recovery-locks.test.ts`                  | [Offline abrupt-exit acceptance](../docs/recovery.md#offline-abrupt-exit-acceptance)                                |
| Two concurrent sellers                       | `tests/lab/http-multiseller-acceptance.test.ts`                                           | Below                                                                                                               |
| Paid-channel recovery, two delegated clients | `tests/lab/paid-channel-recovery-acceptance.test.ts`                                      | Below                                                                                                               |
| Paid session conversations                   | `tests/lab/paid-conversation-startup.test.ts`, `tests/lab/paid-session-streaming.test.ts` | Below                                                                                                               |
| Agent tool loop                              | `tests/lab/tools-acceptance.test.ts`                                                      | Below                                                                                                               |

Run a file-based acceptance with
`node --import tsx --test tests/lab/<file>.test.ts`. The standalone
`acceptance:identity` command fails, rather than skips, when native transport is
unavailable.

### Two concurrent sellers

`http-multiseller-acceptance.test.ts` runs the real buyer HTTP entry against two
product seller processes. It covers concurrent execution and reuse after a buyer
restart, the verified final charge and refund, queue expiry, HTTP disconnect, a
shared-budget race, and an uncertain payment on one seller that blocks only that
seller and survives restart without replaying a prompt. Cancellation waits for
the server-side close; no case passes by timing out. Only numeric and status
evidence leaves the scenarios. It is local composition evidence, not a
live-chain, deployed-program, real-engine or power-loss acceptance.

### Paid-channel recovery with two delegated clients

`paid-channel-recovery-acceptance.test.ts` runs the real buyer HTTP entry with a
product seller process, an instrumented in-memory payment backend and temporary
homes. Two delegated API keys, created through the endpoint the way Desktop and
OpenCode connect, share one payment channel. Run it with
`node --import tsx --test tests/lab/paid-channel-recovery-acceptance.test.ts` on
Node 24.22.1; each case has a 90 s timeout, client request deadlines are 30 s
and the held replacement deposit is bounded at 60 s. Like the other Iroh runs it
skips with a reason where the native binding or IPv6 loopback is unavailable.

It asserts the isolated-fixture recovery items: the healthy baseline funds
exactly one deposit for two client requests, charging each key only its own
approved amount with no abandoned reservations; a channel that its owner closed
between turns refuses both clients unsent with the evidenced blocker
`PAYMENT_SESSION_CLOSED`, zero new deposits and zero new seller dispatches,
across a buyer restart; an uncertain outcome keeps the spending block on both
keys with the full reservation retained and no automatic paid replay, across a
restart; and concurrent sends under one replacement authorization fund exactly
one replacement channel on top of the original, serve one racer and refuse the
other unsent.

Skipped scenarios, which stay with the separately authorized manual run: the
real Desktop and OpenCode binaries, any live network (devnet or mainnet), expiry
by clock, injected busy-seller, engine, balance-lookup and disconnect failures,
the manual status-check and review action in Desktop, and the real OpenCode
retry policy.

### Paid session conversations

`tests/batch-conversation*.test.ts` cover complete-history recounting, quote,
context and budget bounds, cumulative approvals, cancellation and lost-ACK
restart. `batch-legacy-vectors.test.ts` freezes the v1 bytes.
`batch-streaming.test.ts` and `batch-stream-protocol.test.ts` cover visible text
before engine completion, one reused deposit, sequence and correlation,
backpressure and recovery.

`paid-conversation-startup.test.ts` and `paid-session-streaming.test.ts` run the
product buyer HTTP entry and a native Iroh seller in single-session and pooled
modes, reusing one deposit across requests and a peer restart. A cancellation
before a verified terminal never creates an approval or retries a prompt.

The opt-in `tests/lab/paid-conversation-tokenizer.test.ts` uses the real pinned
public tokenizer artifacts without an engine. Set `GYBLOS_TEST_TOKENIZER_HOME`
to an owned `/tmp/gyb-paid-chat-tokenizer-*` (or `/private/tmp/...`) home
prepared with `prepareModelTokenizer`. The test re-checks both artifact hashes
and refuses any other location. Without the variable it is skipped.
`tests/lab/cli-e2e-channel-prepare.test.ts` serves the same files to the real
commands when the variable is set, and a small word counter otherwise.

### Delegated channel renewal with OpenCode and fetch

The driver uses the actual local buyer HTTP endpoint, a synthetic funded seller
and an isolated spending key. On macOS with native Iroh and the OpenCode CLI,
run all three scenarios:

```sh
OPENCODE_BIN="$HOME/.opencode/bin/opencode" node --import tsx tests/lab/opencode-renewal.ts
```

To run only the direct HTTP scenario on a supported native platform:

```sh
node --import tsx tests/lab/opencode-renewal.ts --fetch-only
```

Each scenario starts with fresh homes and spends through normal paid requests
until the remaining escrow is below the next quote. The direct fetch and
OpenCode scenarios verify a complete paid answer on the replacement. The mixed
scenario additionally holds the opening while two fetch requests reach the buyer
alongside the active OpenCode turn. Assertions count seller dispatches, accepted
approvals and deposits, match the original charge and refund, and check the
shared key balance. The client reports cold and warm first visible text, first
text during renewal, and the synthetic hold time in milliseconds. OpenCode CLI
timings include process startup. Each CLI invocation is bounded at 55 seconds.
Each scenario allows 180 seconds including setup and conditioning.

### Agent tool loop

`tools-acceptance.test.ts` runs the product seller and `buyer:free` with a
scripted in-memory provider. OpenAI and Anthropic client formats each complete a
JSON and a streaming tool loop: two generations and two execution dials per
loop. Negative cases cover invalid schemas and results, a seller without tool
support, malformed provider output, interrupted terminals and disconnect
cancellation without retry. Financial factories fail if called, and a fetch
allowlist rejects any other I/O. It doesn't prove live agents, provider behavior
or tokenizer billing.

### Coding agents on a paid seller

`tests/lab/cli-e2e-coding-agents-*.test.ts` run Codex, Claude Code, OpenCode and
Pi to the end of a task, with the settings that `gyblos buyer agent` writes or
prints and a buyer API key. The buyer, the seller and the channel are real; the
chain is local and the engine is scripted, so no model, wallet or network is
used. Each case checks the files the agent leaves, the exact charge (engine
usage, key spend, channel and wallet) and that nothing is refused. Speed is
printed, not judged, because it depends on the machine: one JSON line per case
has the times, the engine calls and the retries of the tool. The limits on time
are wide and catch a hang: 30 seconds that Gyblos adds to a step, holds a
question without asking the engine, or makes a tool wait after a refusal; 90
seconds for the first answer, which opens the channel; and the time limits of
each run and case.

The quick steps case shows that a buyer is not held to 30 questions a minute:
the engine of the seller must see more than 30 in one minute, with no refusal
and no retry. The case stops asking after 150 seconds. A run that does not pass
30 prints `NOT TESTED`, the count and the longest wait: it was a slow machine,
or a limit, and the case does not tell which.

Each coding agent gets two 40 KB files dense with numbers. It writes one in a
single tool call and hits the output limit on the other. Codex and Pi write the
CSV in full, and Claude Code and OpenCode write the SVG in full. Both formats
exercise both outcomes. A tool may stop at the output limit, and the buyer pays
only for what arrived.

The long conversation case prints 28 KB in each of 30 steps, more than the
context that the endpoint announces for a paid model, at four bytes per token.
Its price is ten times lower, so the channel lasts and no step waits for a
recharge, which has its own tests. The tool must compact at least once and still
end the task: every step is asked once, no answer is lost on the way, and no
question is refused or left without an answer. The one exception is a question
refused because its request is over the limit, which must be followed by a
compaction. Claude Code, OpenCode and Pi compact below the context that the
endpoint announces, before any refusal. OpenCode does it beside its next
question, so that one still carries the whole conversation. Codex keeps part of
each output and compacts at the size its settings give.

The cases of 80 quick steps and of the long conversation have one file per
agent, because the cases of a file run one after another and the four together
set the time of the whole `lab` job. The ten-step and provider-limit scenarios
run their Codex cases together in a separate file for the same reason.

The tools are pinned in `lab/tools/coding-agents`, outside the workspace,
because they take about 1 GB:

```sh
pnpm --dir lab/tools/coding-agents install --frozen-lockfile
node --import tsx --test "tests/lab/cli-e2e-coding-agents-steps*.test.ts"
```

A missing tool skips its cases by name, and CI fails on a skip. Each agent runs
in a temporary home and reaches only loopback: `sandbox-exec` on macOS, a
network namespace on Linux, which needs `sudo` without a password. A request to
any other host is blocked; it also fails the case when it uses the proxy
settings of the agent, and a direct attempt is blocked without being reported.
The suite does not prove the behavior of a real model.

### Coding agents with a real model

`pnpm lab:real-agents` gives the same four agents a real task, with answers from
two models of OpenRouter. It costs real money, so only the owner of the key
starts it; it never runs in CI. The chain, the seller and the buyer are the ones
above, and no real USDC moves. It needs macOS.

```sh
pnpm lab:real-agents check   # one run, about 0.02 USD
pnpm lab:real-agents full    # 30 runs, about 0.60 USD
```

The key is one line, `OPENROUTER_API_KEY=...`, in
`~/.config/gyblos-agents/openrouter.env`, with mode 600. OpenRouter must limit
the key to 5 USD or less. The command reads the file once and holds the key in
memory, in the part that stands in for the seller's engine and calls OpenRouter.
The seller, the buyer and the agents never receive it.

`full` starts with three situations, once with each model, and then gives the
plain task to each agent three times:

- `one-tool`: OpenCode asks for one tool call at a time.
- `json`: Codex asks for a last answer that follows a JSON schema.
- `long`: Claude Code reads 16 long files on a channel of 0.20 USDC, so the
  conversation is compacted and the channel is recharged.

Before each question the command reserves the most it could cost, and stops when
4.50 USD are spent in total, or 0.10 USD in one check. An interrupted `full` run
goes on where it stopped, and does again the runs that did not pass because
OpenRouter failed or because the situation did not happen. A run in which Gyblos
failed is kept; delete its folder to do it again. The results, with the prompts
and answers, stay in `~/gyblos-agents-results`.

The agents run commands written by the model. Their sandbox blocks reading the
home folder, writing outside the folder of the run, signals to other processes,
the keychain, opening apps, and the network, except the gateway of the run and,
for OpenCode, the port of its own server.

macOS lets every program of a user read the environment and the arguments of the
others, and the sandbox cannot block that. Do not keep a secret in the
environment of another program while this test runs. The key of this test is
never in one.

`PASS` is about Gyblos: the tool finished, Gyblos added less than 90 seconds to
the first answer and 10 to each later one (70 in `long`, which waits for its
recharges and must stay on one channel), charged exactly, and refused nothing
except a conversation that was too long and that the tool then compacted.
Whether the model did the work well is said apart. `NOT TESTED` means that the
situation did not happen, for example because the tool never compacted the
conversation. `STOPPED` means that the run reached a limit of this test, or that
OpenRouter refused the key, its money or the request. Neither is a fault of
Gyblos. A run that did not pass says why at the end of its line.

### Interrupted OpenCode generation on a paid channel

On macOS with native Iroh available, run the installed OpenCode executable in an
isolated temporary home. The command was exercised with OpenCode 2.3.2 and Node
24.22.1. It uses a synthetic seller, an instrumented payment backend and a
loopback-only network sandbox for the client.

```sh
OPENCODE_BIN="$HOME/.opencode/bin/opencode" node --import tsx tests/lab/opencode-interruption.ts
```

The driver starts a conversation, then cuts the OpenCode-to-buyer HTTP stream
after delivering an approved 65-character prefix. The generator waits for the
buyer to forward the HTTP disconnect to the seller before stopping. The proxy
records unexpected input, upstream or stream failures with the local diagnostic
envelope and forwards the buyer's retry headers. Each OpenCode invocation has a
55-second timeout. Timestamps are milliseconds from the start of the experiment
and include CLI startup for each submitted turn.

The interrupted question must produce a visible partial answer and one client
retry, with one seller generation and one accepted checkpoint for that turn. The
key stays blocked until attributable settlement evidence arrives. The driver
supplies a synthetic finalized settlement of 240 atomic units. The next paid
question triggers automatic verification of the 136 units due for the
interrupted turn and completes with the original key and one replacement.
Another paid turn succeeds after restarting the buyer. The final free control
uses the same conversation and key after the fixture republishes the model. The
driver checks six generations, five paid approvals, two deposits including the
initial one, and no remaining reservation. Finality and offer availability are
controlled.
