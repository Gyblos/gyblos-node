# Lab

`lab/` holds validation that runs outside the product: devnet proof-of-concept
checks (gates), synthetic acceptance runs and operational tools. Product code
never imports `lab/`. "Gate" is a lab word only; pull requests have required
checks, not gates.

| Path                         | Contents                                                                                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `lab/harness`                | `@gyblos/lab-harness`: gate commands, acceptance runs and their fixtures.                                                                                          |
| `lab/tools`                  | `pnpm identity:fixtures`; the authorized-only `pnpm identity:devnet-run` and `pnpm lab:real-opencode` real-network end-to-end (see below).                         |
| `lab/tools/agent-replay`     | `pnpm lab:agent-replay`: an agent session against local sellers (see below).                                                                                       |
| `lab/tools/scenario`         | `pnpm lab:scenario`: deterministic payment-session transcripts over the offline CLI rig ([docs](../docs/lab-scenario.md)).                                         |
| `lab/tools/concurrency-load` | `pnpm lab:concurrency`: several simultaneous buyers against one real seller process and one engine ([docs](../docs/lab-concurrency.md)).                           |
| `lab/tools/request-baseline` | `pnpm lab:baseline`: repeated free, newly opened and reused-channel requests on one clock, with their charges ([docs](../docs/lab-request-baseline.md)).           |
| `lab/tools/answer-speed`     | `measure.py`: time to first token, tokens per second and token counts of one fixed prompt against any OpenAI-compatible address. Python 3.8 or later, no packages. |
| `lab/tools/desktop-preview`  | `pnpm lab:screenshots`: headless screenshots of every preview screen at two viewports and both themes ([docs](../docs/lab-scenario.md)).                           |
| `tests/support`              | The authorized-only `pnpm lab:devnet-cli` devnet seller and buyer run (see below), built on the CLI end-to-end support.                                            |
| `lab/evidence`               | Curated, redacted reports from earlier authorized runs ([Published evidence](#published-evidence)).                                                                |
| `lab/docs`                   | The pages listed below.                                                                                                                                            |

## Lab pages

- [Lab acceptance runs](docs/node-discovery-acceptance.md): discovery, free
  inference, streaming, identity and receipts, all synthetic and offline.
- [Offline payment-channel program acceptance](docs/paid-native-acceptance.md):
  LiteSVM suites against the bundled program, and how to rebuild it.

[tests/README.md](../tests/README.md) lists every acceptance run and how the
offline suites report counts.

## Devnet seller and buyer end-to-end

`pnpm lab:devnet-cli` is an authorized-only check on the public devnet, never a
CI suite. It runs the real `gyblos` seller and buyer CLIs against devnet through
a loopback RPC proxy, with the CLI end-to-end pieces kept local: a fake engine,
an in-memory discovery index, a synthetic identity registry, a synthetic buyer
sign-in and the loopback transport. Nothing is published to
`discovery.gyblos.com` or the collector, and the child processes can reach only
loopback.

It creates fresh temporary seller and buyer homes with new devnet-only wallets,
prints the seller facilitator and buyer addresses with the devnet SOL and devnet
USDC each needs, and tops them up from the lab funder: the channel check's
persistent `funder` key in the lab home (`pnpm gate:channel --devnet`), which
needs devnet SOL and devnet USDC of its own. It refuses any RPC whose genesis is
not devnet, and a lab home without that key gets a new, unfunded one. Whatever
the funder cannot cover waits up to an hour for a manual top-up from the faucets
named under [Devnet test wallet](#devnet-test-wallet). It then opens a channel
and charges two requests, renews it on exhaustion, closes the replacement
cooperatively with `gyblos buyer channels close`, opens a third and, with the
seller stopped, withdraws it with `gyblos buyer withdraw --yes`. The withdrawal
waits for the 15-minute grace on chain. The JSON report gives each step's
channel states, and every transaction's redacted signature, version and
compute-unit price. On a failure it adds the warn-level diagnostics of both
roles. The temporary homes and their wallets are removed at the end, so any
devnet funds left in them are abandoned; an interrupted run (Ctrl+C) leaves its
temporary homes in the system temporary directory. The command lives in
`tests/support/cli-e2e-devnet.ts` because it reuses the CLI end-to-end support.

## Real-network OpenCode end-to-end

`pnpm lab:real-opencode` is an authorized-only check against the real network,
never a CI suite. Without `GYBLOS_HOME` it provisions and reuses a dedicated
test buyer home at `~/.gyblos-opencode-e2e` from the committed devnet test
wallet fixture (see below); with `GYBLOS_HOME` set it uses that real buyer home
instead. It also needs the real OpenCode binary (`OPENCODE_BIN` or
`~/.opencode/bin/opencode`) and runs on macOS only: `sandbox-exec` is what
confines OpenCode to loopback. It reuses a buyer already listening on the buyer
port or spawns `buyer start` itself, creates a delegated key through the
operator API (`--limit <atomic>`, default `10000`), writes the OpenCode
configuration with the shared generator into a temporary home, runs OpenCode
sandboxed to loopback and expects an exact answer, reports timings and the key's
spend, then revokes the key and removes the temporary home. Secrets never reach
the output. A payment-channel blocker, missing sellers or an expired channel
makes it fail with the buyer's own error, exactly what a real user's tool would
show.

### Devnet test wallet

`lab/tools/devnet-test-wallet.ts` commits the dedicated Solana devnet test
wallet `27b9xbp1dbKDAzE2JExN1ggss7PwdkF99t6NoZE6pEPn`, secret key included. That
exposure is deliberate (a founder decision), not a leak: the wallet exists only
for automated devnet tests and must never hold mainnet assets. Devnet SOL and
devnet USDC are worthless test tokens. Never replace those bytes with a key
controlling real funds.

The test home persists across runs, so a payment channel opened on one run is
reused by the next; the first paid run is slow (channel opening waits on devnet
confirmations) and later runs are fast. When the wallet needs refilling, send
devnet SOL from https://faucet.solana.com and devnet USDC from
https://faucet.circle.com to its address; any team wallet can also transfer
devnet funds to it directly.

## Agent replay

`pnpm lab:agent-replay` measures what a coding agent waits for. It starts 1, 2
and 3 local free sellers and the real free buyer HTTP, all offline and on a real
clock. The sellers use a paced synthetic engine and, like the seller daemon,
list their offer through a `SellerOfferSet` and run its renewal and publication
loops. It then replays an OpenCode turn (3 parallel requests) and a 10-turn tool
loop.

For each request it writes a JSONL line with time to headers, time to first
token, total time, HTTP status and code, and the seller that served it. It
prints a summary with percentiles, failures and seller cooldowns.

Each run writes a new `agent-replay-<runId>.jsonl`. Its records carry the run id
and the engine mode. `--out <dir>` chooses the directory, and creates it if
needed; without it, the file goes to a new temporary directory. `--ollama` uses
the gate Ollama engine instead, so the synthetic pacing does not apply.

## Batch-settlement channel check

`pnpm gate:channel` exercises the SDK's `batch-settlement` scheme directly
against the official payment-channel program (`CHANNEL_PROGRAM` in
`packages/config/src/network.ts`), outside the node:

1. The buyer deposits 5,000 once.
2. It pays three requests (145, 210 and 95) with metered vouchers signed by the
   seller's operator key.
3. The seller redeems them in one claim and distribution.
4. The buyer gets the rest back with a cooperative refund.

The check fails unless the seller receives 96% of the 450 charged (rounded
down), the Gyblos treasury 4% (rounded down), the program treasury the rounding
remainder, the refund is 4,550 and the buyer spends no SOL. This check takes the
fee out of the seller's charge with a flat 96/4 split. Product payment sessions
use the same scheme with their own fee arithmetic; see
[payment-sessions.md](../docs/payment-sessions.md).

The fee is committed when the channel opens, through `extra.splits` (seller
first, then the treasury; one to four distinct recipients, basis points summing
to 10,000). The buyer's client opens such a channel only if its `approveSplits`
callback accepts the exact list. Without `extra.splits` the SDK pays 100% to
`payTo`. This comes from the local `@x402/svm` patch, proposed upstream in
[x402-foundation/x402#4166](https://github.com/x402-foundation/x402/issues/4166);
its justification is in
[docs/payments.md](../docs/payments.md#local-x402svm-patch).

By default the check needs a loopback validator (Agave 4.x; Solana 1.18 cannot
run the program) loaded with the program dumped from devnet:

```sh
solana program dump -u devnet CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX channels.so
solana-test-validator --reset --bpf-program CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX channels.so
pnpm gate:channel
```

It uses throwaway keys and a fresh test mint. Its transactions use the product
pricing (`PAYMENT_TRANSACTION_PRICING`): version 0 and the product compute-unit
price.

`pnpm gate:channel --devnet` runs against the public devnet RPC and sends real
devnet transactions, so run it only when approved. It keeps its keys in
`.local/lab/batch-channel-check/keys.json` (mode `0600`; a more open file is
refused). Only the funder key needs devnet SOL; when it has none, the check
prints the funder address and exits with code 2.

## Published evidence

Only three curated, redacted reports are committed in `lab/evidence/`:

| Report           | What it shows                                                                           |
| ---------------- | --------------------------------------------------------------------------------------- |
| `gate-0006.json` | Docker lab: flat network and relay passed; Docker NAT-direct did not.                   |
| `gate-0007.json` | Earlier native attempts between a Mac and a VPS (historical).                           |
| `gate-0008.json` | Three sequential paid inferences between a Mac seller and a VPS buyer over direct Iroh. |

They contain public signatures, amounts and route categories only: no keys,
prompts, answers, IP addresses, RPC URLs or raw logs. What these runs prove, and
what they don't, is in [limitations.md](../docs/limitations.md).

When a payment outcome is unclear, see [recovery.md](../docs/recovery.md).
