# Running a node from a checkout

This is the engineering and self-hosting reference for running a seller node or
a local buyer from a source checkout, and for how the installers and release
packages work. Mainnet is the default; devnet is the optional test network, and
sections name it where behavior or setup differs.

If you install a seller with the installer, Docker image or npm package, follow
the public handbook instead:
[install a seller](https://docs.gyblos.com/en/sellers/beta-guide),
[sell from your own vLLM server](https://docs.gyblos.com/en/sellers/vllm),
[register and publish](https://docs.gyblos.com/en/sellers/register-publish),
[operate it](https://docs.gyblos.com/en/sellers/operate), the
[CLI reference](https://docs.gyblos.com/en/reference/cli) and the
[configuration reference](https://docs.gyblos.com/en/reference/configuration).
To call Gyblos from your own code, see
[Connect your coding tools](https://docs.gyblos.com/en/buyers/use-from-code).
The site's source is `apps/docs/content/docs/`.

On this page:

- [Local home](#local-home) and [Roles and files](#roles-and-files)
- [Seller](#seller): native seller, [service](#running-the-seller-as-a-service),
  [registration](#seller-registration-beta-registration),
  [status](#seller-status), [Docker](#docker), [installers](#install-script) and
  [release packages](#releasing-the-seller-image)
- [Buyer](#buyer): [`config.toml`](#optional-buyer-config-toml-and-discovery),
  [free endpoint](#free-v2-buyer-endpoint),
  [paid endpoint](#paid-v2-buyer-endpoint)
- [Control queries](#control-queries), [Peer transports](transports.md),
  [Relays](#relays), [Relay-only and privacy](#relay-only-and-privacy),
  [Free execution on the seller](#free-v2-seller-execution),
  [Receipts](#private-free-inference-receipts),
  [Environment variables](#other-settings)

## Local home

All node data lives under one local home, `GYBLOS_HOME`. Its default depends on
how the node runs:

| Install                           | Default home                                     |
| --------------------------------- | ------------------------------------------------ |
| Source checkout (`pnpm ...`)      | `.local/gyblos` in the working directory         |
| Docker seller image               | `/data` (the `gyblos` volume)                    |
| Packaged release (installer, npm) | `~/.gyblos` (`%USERPROFILE%\.gyblos` on Windows) |

Each role has its own directory, so one machine can hold a local buyer and a
seller side by side without sharing keys or journals:

| Path                              | Contents                                                                                    |
| --------------------------------- | ------------------------------------------------------------------------------------------- |
| `<home>/buyer/`                   | Buyer keys, role, `config.toml`, `api-token`, payment journals, locks, receipts, logs.      |
| `<home>/seller/`                  | Seller keys, role, status, engine readiness, public sequence, registration, receipts, logs. |
| `<home>/artifacts/tokenizer/`     | Pinned public tokenizers by metering profile (safe to download again).                      |
| `<home>/artifacts/ollama-models/` | Lab-only cache of the pinned model for the lab's own Ollama.                                |

Lab state lives in a separate `GYBLOS_LAB_HOME` (default `.local/lab`); see
[lab/README.md](../lab/README.md). The lab may use `<home>/artifacts/` as a
public cache, but it never reads or writes a role directory.

Keep a custom `GYBLOS_HOME` or `GYBLOS_LAB_HOME` outside the repository or under
`.local/`. Only `.local/` is ignored by git.

### Moving data from the old layout

Very old checkouts kept role data in `.local/p2p/` (one role per checkout), the
tokenizer in `.local/devnet/tokenizer/`, models in `.local/ollama/models/` and
lab state in `.local/devnet/`. Nothing is migrated automatically. When a home
directory is missing but its old path exists, setup and startup stop with
`LEGACY_LOCAL_LAYOUT` and name both paths. A fresh role next to an old, possibly
uncertain payment journal could otherwise lose recovery state (see
[recovery.md](recovery.md)).

The check only tests whether the old path exists; it never reads it. It applies
whether or not `GYBLOS_HOME` is set. For the lab, the test is lab state, not the
directory: an empty or lock-only `.local/lab` does not count, so every lab
command keeps refusing until the old lab files are moved.

Before you move anything:

- Stop every node, buyer and lab process.
- Never merge into an existing destination. `mv` would put the old directory
  inside it and hide its journal one level down. If a destination exists, stop
  and compare the two directories by hand. Remove an empty one with `rmdir`,
  which refuses a non-empty directory.
- Run the commands from the same working directory. `ls .local/p2p` shows
  `buyer.json` for a buyer or `owner.json` for a seller.

Choose the role destination (`buyer` below, or `seller`), then run this block.
It uses `GYBLOS_HOME` and `GYBLOS_LAB_HOME` when set, stops on the first
failure, and runs in a subshell so a failure does not close your terminal. It
refuses existing destinations, including dangling symlinks. Omit moves whose
source never existed.

The lab config records absolute key paths. After the move, the block rewrites
only keys directly inside the old lab directory to the new directory. It keeps
the original config as `config.json.bak` and stages the replacement before
renaming it. Unexpected key paths stop the block for manual review. It never
reads or rewrites keys or journals.

```sh
(
  umask 077
  product_home=${GYBLOS_HOME:-.local/gyblos}
  lab_home=${GYBLOS_LAB_HOME:-.local/lab}
  move() {
    if [ -e "$2" ] || [ -L "$2" ]; then
      echo "stop: destination exists; compare by hand" >&2
      return 1
    fi
    mkdir -p "$(dirname "$2")" && mv "$1" "$2"
  }
  move .local/p2p "$product_home/buyer" || exit 1  # seller checkout: use seller
  move .local/devnet/tokenizer "$product_home/artifacts/tokenizer" || exit 1
  move .local/ollama/models "$product_home/artifacts/ollama-models" || exit 1
  move .local/devnet "$lab_home" || exit 1
  node --input-type=module - "$lab_home/config.json" <<'NODE' || exit 1
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { basename, dirname, isAbsolute, resolve } from 'node:path';
try {
  const file = resolve(process.argv[2]);
  const original = readFileSync(file, 'utf8');
  const config = JSON.parse(original);
  for (const [role, path] of Object.entries(config.keys)) {
    if (typeof path !== 'string' || !isAbsolute(path) ||
        dirname(path) !== resolve('.local/devnet')) throw new Error();
    config.keys[role] = resolve(dirname(file), basename(path));
  }
  writeFileSync(file + '.bak', original, { flag: 'wx', mode: 0o600 });
  writeFileSync(file + '.migrating', JSON.stringify(config, null, 2) + '\n',
    { flag: 'wx', mode: 0o600 });
  renameSync(file + '.migrating', file);
} catch {
  console.error('stop: review the moved config and any backup manually');
  process.exitCode = 1;
}
NODE
  if [ -e .local/identity/keys ] || [ -L .local/identity/keys ]; then
    move .local/identity/keys "$lab_home/identity/keys" || exit 1
  fi
)
```

Review the moved `config.json` and its key paths before you restart anything,
then delete `config.json.bak`: the old copy may hold an RPC URL with an API key.
After a failure, inspect the source and destination and resume only the
remaining moves; do not repeat the whole block. An incomplete config rewrite
leaves the moved config and the original backup for manual recovery.
`.local/identity-validator/` is disposable test scratch and is not checked.

## Roles and files

`pnpm node:setup --role <buyer|seller> --mint <mint>` creates the role
directory, `role.json`, the Iroh node key (`node.key`) and the role's Solana
keys with private permissions. The USDC mints are:

```text
mainnet  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v
devnet   4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU
```

These are `MAINNET_USDC` and `DEVNET_USDC` in `packages/config/src/network.ts`;
the installer uses the same values (`install.sh`), and `pnpm buyer:init` uses
mainnet USDC unless `--network devnet`. Setup never overwrites existing keys. An
existing role with a different role or mint stops with an error; a different
mint needs its own `GYBLOS_HOME`. Setup records `GYBLOS_RPC_URL` as the role's
`rpcUrl` when one is set; otherwise the default RPC follows the mint: mainnet
USDC uses the mainnet RPC and other mints use the devnet RPC.

A seller gets an owner key, a node key and two payment keys: the authorizer and
the fee payer (`facilitator.json`). Its payout address is the owner, so any
offer can be free or priced. Running setup again on a seller that has no payment
keys adds them and keeps its NodeId, owner and registration. If its node or
owner key file is missing, setup changes nothing and answers
`ROLE_KEYS_MISSING`: restore the file from the backup first. The installer runs
setup on every run for this reason.

| File                                                | Role   | Contents                                                                                                               |
| --------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------- |
| `role.json`                                         | both   | Role, mint, RPC URL, NodeId and public addresses.                                                                      |
| `node.key`                                          | both   | Iroh secret key (private).                                                                                             |
| `buyer.json`                                        | buyer  | Buyer wallet key.                                                                                                      |
| `owner.json`, `authorizer.json`, `facilitator.json` | seller | Owner, authorizer and fee payer keys.                                                                                  |
| `config.toml`                                       | buyer  | Which sellers and terms the buyer accepts ([reference](#optional-buyer-config-toml-and-discovery)).                    |
| `api-token`                                         | buyer  | Operator token for both buyer modes ([endpoint token](#endpoint-token)).                                               |
| `hidden-values.txt`                                 | buyer  | Optional values to hide from sellers, one per line ([ADR 0101](adr/0101-hide-recognized-keys.md)).                     |
| `payments/`                                         | both   | The role's payment-session channel journals.                                                                           |
| `status.json`                                       | both   | `starting` with a phase, then `ready`; a seller lists each offer's index, model, engine kind and whether it is listed. |
| `offer-earnings.json`                               | seller | Optional private model cost, revenue and savings estimates over seven UTC days ([Seller status](#seller-status)).      |
| `cached-input.json`                                 | seller | Input tokens read from the engine's cache, by model and UTC day, for 7 days ([Seller status](#seller-status)).         |
| `engine-readiness.json`                             | seller | Each offer's latest private warmup outcome, by index.                                                                  |
| `receipts/`                                         | both   | Signed free-inference receipts ([Receipts](#private-free-inference-receipts)).                                         |
| `diagnostics/`                                      | both   | Local operational logs, read with `pnpm gyblos logs` ([diagnostics.md](diagnostics.md)).                               |

## Seller

Prerequisites:

- Node.js 24.22.1 or later and the pnpm version pinned in `package.json`, with
  dependencies installed (`pnpm install --frozen-lockfile`).
- [Ollama](https://ollama.com) installed (`ollama --version`), or an OpenAI- or
  Anthropic-compatible engine URL.
- About 1.5 GiB of free memory for the engine above the seller itself, or 0.5
  GiB for a loopback `openai` engine such as vLLM, which should already hold its
  model; startup checks it. On Linux that check needs cgroup v2 with its memory
  controller.

Run a dedicated Ollama, used only for selling, on loopback. Leave it running in
its own terminal:

```sh
OLLAMA_HOST=127.0.0.1:11435 OLLAMA_MODELS=$HOME/.gyblos-ollama OLLAMA_NO_CLOUD=1 OLLAMA_NUM_PARALLEL=1 OLLAMA_MAX_LOADED_MODELS=1 ollama serve
```

To answer several requests at once, raise `OLLAMA_NUM_PARALLEL` together with
`max_concurrent_requests` ([seller limits](configuration.md#seller-limits)).

In another terminal, set up the seller and start it:

```sh
OLLAMA_HOST=127.0.0.1:11435 ollama pull qwen3:0.6b
pnpm node:setup --role seller --mint EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v
pnpm node:tokenizer
pnpm gyblos seller init
pnpm gyblos doctor
pnpm node:start
```

1. `ollama pull` downloads the pinned model. `ollama list` must show ID
   `7df6b6e09427` for `qwen3:0.6b`; another digest makes doctor report
   `ENGINE_UNAVAILABLE`.
2. `node:setup` creates the seller keys for mainnet USDC, matching the
   `network = "mainnet"` that `seller init` writes (see
   [Roles and files](#roles-and-files)). Set `GYBLOS_RPC_URL` to a dependable
   mainnet RPC first; the public one is rate-limited. To test on devnet instead,
   use the devnet mint here and set `network = "devnet"` in the written
   `config.toml`.
3. `node:tokenizer` downloads and verifies the pinned public tokenizer. Doctor
   reports it as `NOT_NEEDED` when every offer's usage is declared by its
   provider.
4. `seller init` asks for the engine (`ollama`, `openai` or `anthropic`), its
   URL (default: the dedicated Ollama above), the model, the daily token caps
   and whether to list the seller in discovery (default no). It writes
   `GYBLOS_CONFIG` or `./config.toml` with one free offer. See
   [`seller init`](#seller-init) below.
5. `doctor` runs the read-only startup preflight. Its last line is
   `Result: READY`, and it prints the seller's public `nodeId` and `owner`.
   `pnpm gyblos doctor --online` also calls remote engines, reads missing
   payment token accounts and warns when this machine's clock is more than 2 s
   off the discovery index.
6. `node:start` runs the seller in the foreground until you press Ctrl-C.

Offer rules (which engines, models and URLs startup accepts, free caps, paid
offers and the fee payer) live in
[configuration.md: Seller startup](configuration.md#seller-startup). To charge
for an offer, see [Get paid](https://docs.gyblos.com/en/sellers/get-paid).

### `seller init`

When supported by the engine, `--thinking chat_template` writes the thinking
switch for a vLLM chat template and `--thinking enable_thinking` writes the
top-level OpenAI-compatible switch. Both apply to `--engine openai` only. Set
`--max-concurrent-requests 1` to accept one generation at a time across all
offers and [transports](transports.md). Omitting either option keeps the
original defaults. Check `gyblos --help` on the installed build.

Without a terminal, `seller init` takes flags and defaults: `--engine`, `--url`,
`--model`, `--upstream-model`, `--context-tokens`, `--api-key-env <NAME>|none`,
`--thinking`, `--max-concurrent-requests`, `--daily-cap`, `--per-buyer-cap`,
`--transport iroh|https|both`, `--https-origin`, `--https-bind`,
`--network mainnet|devnet`, `--publish` or `--no-publish`, and `--force`.
Without `--network`, a home whose `config.toml` or seller role
(`seller/role.json` in the home, which is `GYBLOS_HOME` or the default
`.local/gyblos` folder of a source checkout) is on devnet, or cannot be read, is
left as it was: the command stops and writes nothing, even with `--force`. Pass
`--network` with that home's network to continue it. It writes the file with
mode 0600, because an engine URL may carry a key in its path. It replaces an
existing file only with `--force` and never writes through a symlink. It writes
nothing when the file format or startup's offer rules would refuse the values.
It handles no secret: API keys and the optional relay token stay in the
environment or `seller.env`, and it prints only their variable names.
`examples/seller-daemon.toml` is an equivalent file to copy instead.

See [peer transports](transports.md) before enabling HTTPS. An HTTPS or
dual-mode initialization can report `data.transportMode` in `--json`. The
default and explicit Iroh modes keep the legacy configuration format. In an
interactive run without transport or publication flags, the listing question
also accepts `https` or `both` to set up the origin and listener before a
separate publication decision. Choosing HTTPS grants no consent to publish the
hostname.

### Engine on the same machine

The seller never starts Ollama. Startup warms each offer in order at its own
engine URL, checks memory headroom for engines on this machine, and signs its
public records once one offer is ready. It warms the others again in the
background and lists each one when it is ready.

Use a dedicated Ollama with its own models directory (`OLLAMA_MODELS`), so the
Ollama app cannot remove or replace the model. A shared instance can evict the
pinned model or slow it down, which buyers see as `ENGINE_TIMEOUT` or a
withdrawn offer.

> **Warning:** Never expose the seller's Ollama to the network
> (`OLLAMA_HOST=0.0.0.0` or the app's "Expose Ollama to the network" setting).
> Ollama has no authentication: anyone who reaches it can replace or delete the
> model, and the seller trusts whatever answers on the offer URL. Keep the
> loopback address, and run the seller on a machine where only you can bind
> local ports.

### Stopping the seller

Stop with Ctrl-C, not Ctrl-Z (which only suspends the process). Stopping
withdraws the seller from discovery and saves its public sequence. Further
Ctrl-C presses, and SIGTERM from a supervisor, are ignored with a notice during
that stop, so wait for the prompt.

If a stop hangs, Ctrl-\\ (SIGQUIT) ends the process, but it can interrupt the
withdrawal or a state write and leave a sequence lock. A crash, closing the
terminal or `kill -9` can also leave a lock. The next start replaces it when
nobody can be using it. If the seller still refuses, run `pnpm gyblos doctor`
and follow the guarded
[sequence recovery procedure](discovery.md#seller-duties). Never reset the
persisted sequence high-water mark.

### Running the seller as a service

Once `pnpm gyblos doctor` reports `READY`, the seller can run in the background
and restart with the machine. Run these commands as the account that owns the
seller home and keys, never as root:

```sh
pnpm gyblos seller service install --dry-run
pnpm gyblos seller service install
pnpm gyblos seller service stop
pnpm gyblos seller service start
pnpm gyblos seller service uninstall
```

`--dry-run` prints the unit and changes nothing; `install` writes and starts it;
`stop` and `start` keep the installed unit, so a stopped seller starts again at
the next login (at boot on Linux with lingering on) and after
`gyblos seller update`; `uninstall` stops and removes it. If an offer has an
`api_key_env`, put its `NAME=value` line in `<home>/seller.env` (mode 0600)
first.

- The service sees only `<home>/seller.env`, plus `GYBLOS_HOME` and
  `GYBLOS_CONFIG` resolved to absolute paths from the directory where you run
  `install`. Install first runs the offline doctor with exactly that environment
  and writes nothing unless it is `READY`, so an API key exported only in your
  shell is reported as missing.
- `seller.env` holds any `api_key_env` variables and, only for a relay that
  requires one, `GYBLOS_RELAY_TOKEN`. It is optional. When present it must be a
  regular file you own, mode 0600, not a symlink. Each line is `NAME=value` with
  no spaces, quotes, `$`, backticks, backslashes, `#`, `~` or shell operators in
  the value, because systemd and the macOS agent read only that form. It may not
  set `GYBLOS_HOME`, `GYBLOS_CONFIG`, `PATH`, `HOME`, shell variables (`UID`,
  `IFS`, `BASH*` and similar) or `NODE_*`, `LD_*`, `DYLD_*`, `TSX_*` or
  `OPENSSL_*` variables. No line, comment included, may contain a backslash or
  carriage return.
- The engine is not part of the service. Run Ollama as its own service (its
  Linux installer creates one) on the offer URL.
- Installing again refuses while a unit exists; uninstall first. The unit runs
  this checkout with the Node that ran `install`, so reinstall after moving
  either.

| Platform | Service                                                                                | Logs                                 | Limits                                                                                      |
| -------- | -------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------- |
| Linux    | systemd user unit `~/.config/systemd/user/gyblos-seller.service`                       | `journalctl --user -u gyblos-seller` | `MemoryMax` (`--memory`, default and minimum `2048M`), `CPUQuota` (`--cpu`, default `100%`) |
| macOS    | launch agent `~/Library/LaunchAgents/com.gyblos.seller.plist`, while you are logged in | `<home>/service.log`                 | none; the startup headroom check still applies                                              |
| Windows  | none: no background service. Run `gyblos seller start` in a terminal you keep open     | the terminal running the seller      | not applicable                                                                              |

On Linux the unit stops the seller with SIGINT and waits 120 s for withdrawal.
It restarts the seller on failure but gives up after 5 failed starts in 10
minutes; `gyblos seller service restart` clears that once you fix the cause. An
engine that is still loading is not a failure: the seller waits for it. A user
unit stops when you log out and does not start at boot unless lingering is on
(`sudo loginctl enable-linger ACCOUNT`, once). On a server where the seller has
its own account, enable lingering, then run the commands in a login shell of
that account (`sudo -iu ACCOUNT`). Replace `ACCOUNT` with that account's name.

On Windows there is no background service: `gyblos seller service` (install,
uninstall, stop, start and restart) reports `SERVICE_PLATFORM_UNSUPPORTED`. Run
the seller in the foreground with `gyblos seller start` in a terminal you keep
open; it runs only while that terminal stays open.

<a id="seller-registration-beta-registration"></a>

### Seller registration

The discovery index lists only sellers admitted through registration
([discovery-index.md](discovery-index.md#seller-registration-registrations)).
Register once, then publish:

```sh
pnpm gyblos seller register
```

It sends only the public NodeId to the index and takes no flags. The operator
steps, including Solana enrollment and funding, are in
[Register and publish](https://docs.gyblos.com/en/sellers/register-publish).

What the command does:

1. It checks this home's seller role and that `node:start` would accept the
   configuration and `discovery.url`. On `network = "mainnet"` the role must
   sell mainnet USDC, and on any network `discovery.url` must not be another
   network's default index; otherwise it stops with `REGISTER_NETWORK_MISMATCH`.
2. It prints the index origin, then sends only this home's public NodeId.
3. If the NodeId has no 8004 agent registry entry, a terminal offers to register
   it in the 8004 registry of the configured network. The owner wallet pays. The
   command shows the estimated SOL cost and asks before it signs and submits.
   Simulation always runs before signing, and the final estimate is never lower
   than the first one. On a terminal it waits for missing SOL: it reads the
   owner's balance periodically, never signs while it waits, and gives up after
   three waits. Without a terminal it stops with the funding hint.
4. `Registered` or `Already registered` (a retry for the same NodeId) means the
   seller may publish. Set `publish = true` under `[discovery]` in `config.toml`
   and restart, or run `sh install.sh publish` for an installed seller.

The asset key and the signed attempt are stored privately in the seller home.
Keep that state if a result is uncertain. Running the command again checks the
saved attempt and may resend the identical signed transaction; it never creates
another asset while that attempt is unresolved. When the saved blockhash is
invalid in a finalized view and all three asset accounts are absent, it can
rebuild with the same asset after fresh consent. Expiry does not prove the
earlier transaction never landed or cost a fee. Inconclusive or partial state
needs operator assistance; never delete it. A verified registration under
another asset of the same owner and NodeId is accepted.

Codes before the index is contacted: `SELLER_ROLE_MISSING`,
`SELLER_ROLE_UNREADABLE`, `SELLER_ROLE_NOT_SELLER`, `REGISTER_CONFIG_INVALID`
and `REGISTER_NETWORK_MISMATCH`. Refusals from the index are static codes with a
hint: `DISCOVERY_IDENTITY_NOT_REGISTERED`, `DISCOVERY_NODE_REVOKED`,
`DISCOVERY_RATE_LIMITED`, `DISCOVERY_UNAVAILABLE`,
`DISCOVERY_REGISTRATION_REJECTED`, or a 404 `DISCOVERY_HTTP_STATUS` when that
index does not take registrations.

Publication itself (renewal, retry, shutdown and sequence recovery) is described
in [discovery.md](discovery.md#seller-duties). `GYBLOS_DISCOVERY_PUBLISH` and
`GYBLOS_DISCOVERY_URL` override `publish` and `discovery.url` for one run. Do
not reset `public-sequence-v2.json` or remove a leftover sequence lock by
script. Running your own index is described in
[discovery-index.md](discovery-index.md).

### Seller status

```sh
pnpm gyblos seller status
pnpm gyblos seller status --online
```

A ready daemon can report `data.daemon.transportMode` in JSON for HTTPS or dual
mode. The mode does not include the origin, listener or TLS credentials. The
online lookup uses `transport=https` for an HTTPS-only seller, `transport=auto`
for both and the legacy query for Iroh. If a dual seller starts on only one
route, `data.daemon.configuredTransportMode` stays `both`,
`data.daemon.degraded` is true and `data.daemon.transportMode` names the working
listener. The lookup follows the active mode.

`seller status` is read-only and uses the same `GYBLOS_HOME` and `config.toml`
as `node:start`. `--online` also looks this NodeId up in the discovery index,
paging it by the served model names. While the index refuses or fails this
seller's publication, the discovery line adds `publishing refused:` and the
static code the daemon keeps in `status.json`. While a model is served, an
`uptime` line then asks the index for this NodeId's public uptime (the share of
five-minute slots with an accepted presence over 24 hours, 7 and 30 days) and
says `online, last presence … ago` or `offline since …`, and a `github` line
shows the GitHub account the index links to this seller and its state (see
[GitHub verification](#github-verification)); these two are the only requests
that carry the NodeId, which the daemon already publishes to the same index. The
output is described in the
[CLI reference](https://docs.gyblos.com/en/reference/cli#status-and-registration).

`Result: RUNNING` (exit 0) needs an active service and a ready daemon.
`STARTING`, `WAITING`, `FAILING`, `STOPPED` and `NOT_CONFIRMED` (no service to
confirm the process) exit 1. `WAITING` means that the service runs and no engine
is ready yet: it names the code, and the seller keeps trying. `FAILING` names
the failed phase, its static code and a hint, such as `SELLER_RELAY_OFFLINE`
when no Gyblos relay answered (check HTTPS and UDP 7842). Receipt counts cover
at most 256 records over 7 days, so a busy seller sees a lower bound. It writes
nothing and prints no buyer, prompt, key or home location.

A `cached input` line for each model shows the share of input tokens that the
engine read from its prompt cache over the last 7 UTC days, today included, from
`cached-input.json`. Only answers whose engine reported a count enter the share;
the line says how many did, and an engine that reports none shows
`not reported by the engine`. vLLM needs `--enable-prompt-tokens-details` and
SGLang `--enable-cache-report`. The file holds no buyer or request and stays
local. Only a count for the individual answer can affect a
[negotiated cache price](payment-sessions.md#cache-reads) or appear in a
[receipt](receipts.md). With `--json` the same totals are in `cachedInput`,
which is `null` when the file cannot be read. A seller that starts with an
unreadable file counts again from zero.

For offers with [cost estimates enabled](configuration.md#cost), check
`estimated earnings` in `gyblos seller status`. The private
`offer-earnings.json` keeps up to 224 rows, one per model and UTC day, each with
totals and its latest sample. The window includes today and the previous six
days. The seller estimates costs from provider usage at the rates in effect for
that generation. Reads and writes replace regular input in the calculation.
Cache savings compare that cost with charging all input at the ordinary cost.
Expensive writes can produce negative savings.

For a completed channel bill the estimate sums the increase in the seller's
share at each checkpoint for the request. The payment program rounds the fee and
the seller's share down separately. The seller estimate excludes the rounding
remainder. Buyer approval may still be pending. An unapproved bill can overstate
revenue. Free and welcome requests generate zero channel revenue. The profit is
revenue less cost. Missing measurements or a missing terminal bill leave gaps.
Check coverage before comparing with invoices. No external billing account is
queried.

With `--json`, `estimatedEarnings` reports each model's `reported` and `missing`
counts, `totals` and `latest`. A missing latest sample gives `null`. The field
is omitted when there are no recent rows. An unreadable file gives `null`.
Amounts use integer strings in units of 10^-12 USD. `marginBps` truncates gross
profit divided by revenue in basis points toward zero, with `null` for zero
revenue. A negative profit sets `loss`. Estimates never authorize a charge or
establish that the seller received funds.

From a checkout, `gyblos seller status` service detection covers the systemd
unit or launch agent that `seller service install` wrote. Inside the seller
image (`GYBLOS_CONTAINER=1`) it looks for the daemon in its own container, so
run it with `docker compose exec`, not `docker compose run`, which starts a new
container that cannot see the seller.

Read local operational logs with `pnpm gyblos logs --role seller` (`--follow`,
`--json` and filters); see
[the CLI reference](https://docs.gyblos.com/en/reference/cli#local-operational-logs)
and [diagnostics.md](diagnostics.md).

### GitHub verification

```sh
pnpm gyblos seller verify github <user>
pnpm gyblos seller verify github <user> --gist <gist URL or id>
pnpm gyblos seller verify github --status
pnpm gyblos seller verify github --cancel
```

`seller verify github` shows buyers which GitHub account runs this seller. It
needs a seller the index already knows: registered (`seller register`) or with a
catalog the index still stores. A seller leaves the listing soon after it stops
publishing (its presence lasts 90 seconds, its catalog 10 minutes), but the
index deletes expired catalogs only when it prunes, which happens only when a
NodeId it has never stored publishes (at most once a minute per Worker
instance), so an unregistered seller may stay eligible for a while; only
registration or ongoing publishing is reliable. The binding has two halves: a
gist owned by `<user>` with a file named `gyblos-proof.txt` that contains the
line `gyblos-node=<NodeId>` (an unlisted gist works too: the index publishes its
id, so the proof is public either way), and a claim signed by the node key
naming the account and the gist, which the discovery index checks
([discovery-index.md](discovery-index.md#github-claims)). Anyone can re-check
the gist; the index does not keep or serve the signature. One `gyblos-proof.txt`
may hold several sellers' proof lines, one per line; only its first 16 KiB
(about 200 lines) is read. The command reads the same part before it sends a
claim, so a line beyond it stops the command with `VERIFY_PROOF_MISSING` and no
claim is sent; a line that moves there after verification turns the seller
`lost` at the next check.

1. The account is lowercased and checked (letters, digits and single hyphens, at
   most 39 characters).
2. The gist: `--gist` if given; otherwise the one this home saved earlier, or
   the one the index already holds for this account. Failing that, if the GitHub
   CLI (`gh`) is installed and signed in as `<user>`, it reuses the proof gist
   an earlier, interrupted run made (found by its description, which names the
   NodeId) or creates one; a failing `gh` ends with `VERIFY_GH_FAILED` and never
   prints its error text. If `gh` is signed in as another account the command
   says so. Otherwise it prints the text to put in a file named
   `gyblos-proof.txt` in a new gist at gist.github.com and asks for its URL on a
   terminal (or, without a terminal, tells you to run it again with `--gist`). A
   gist URL naming another owner is refused (`VERIFY_GIST_OWNER_MISMATCH`).
3. It reads that file's raw text at `<user>`'s own URL, by the same rule as the
   index and stops with `VERIFY_PROOF_MISSING` or `VERIFY_GIST_NOT_FOUND` when
   the proof line is not there yet.
4. It signs the claim with the node key and sends it to the index, which checks
   the gist itself. `Verified` exits 0. Anything else exits 1 with the state and
   what to do: `GIST_NOT_FOUND`, `NODE_ID_MISSING`, or `GITHUB_UNAVAILABLE` (the
   claim stays pending; run it again later). When the index checked this seller
   less than a minute ago (`CHECK_DEFERRED`), a wait of up to 2 minutes is
   waited out once and the claim sent again; a longer wait, or a second
   `CHECK_DEFERRED` after that wait, is reported. A `DISCOVERY_STALE_CLAIM`
   answer is re-signed once with a newer time. A `DISCOVERY_UNKNOWN_NODE`
   refusal means the index does not know the seller yet: register it, or publish
   its models, first.

Progress (account, gist id and last step) is saved in
`<GYBLOS_HOME>/seller/github-verification.json`, owner-only and written
atomically. Each run first asks the index and reads the gist, so stopping it
with Ctrl+C at any point is safe: nothing is signed or sent after Ctrl+C (exit
130), and the next run skips what is done. A saved gist that is no longer on
GitHub is dropped, so a plain rerun makes a new one. Failures lead with a
sentence saying what to do and end with the static code in brackets. A finished
verification run again just says `Already verified`.

`--status` prints the index's view: account, gist URL, state, reason, the last
check attempt (which may be one GitHub did not answer) and, while verified,
since when. `--cancel` signs a cancel claim, so the index stops linking the
seller to the account, and removes the progress file. The gist stays on GitHub;
delete it yourself, or, when other sellers share it, remove only this seller's
line, since deleting it turns their verified links `lost` at their next check.
Only `verified` means the index found the proof; the explorer
(https://explorer.gyblos.com) then shows `@<user>` with a ✓ next to the seller,
and its `Verified only` filter (`?verified=1`) lists only such sellers. The
command prints public identifiers only (NodeId, account, gist URL and the index
origin), never a key or the home location.

### Seller display name

```sh
pnpm gyblos seller name "<name>"
pnpm gyblos seller name --clear
pnpm gyblos seller name --status
```

`seller name` sets an optional public name for this seller, which the discovery
index lists beside its NodeId (`name` in `GET /v1/network`). The name is chosen
by the seller: it is not verified and not unique, so it never proves who runs a
seller; only [GitHub verification](#github-verification) does. Unquoted words
are joined with one space; put `--` before a name that starts with `-`
(`pnpm gyblos seller name -- "-Lab"`). The command checks the name locally with
the shared rule (`parseSellerName` in `@gyblos/protocol/profile-claim`, see
[the profile claim](../packages/protocol/SPEC.md#profile-claim-v1)): 1 to 32
letters, numbers, spaces and `-`, `_`, `.`, `'` after NFKC (typographic
apostrophes become `'`), with accents and other marks only after a letter,
letters from one widely used writing system (Latin may join Han with kana,
Hangul or Bopomofo), no emoji, symbols, joiners, middle dots, modifier letters,
small capitals or invisible characters, and no `gyblos`, `verified`,
`verificado`, `official` or `oficial` even spelled with look-alike letters,
digits or separators. A refused name stops with `NAME_INVALID` or
`NAME_RESERVED` and a sentence saying which part failed, before the key or the
index is used. If the name holds `?` or U+FFFD, the message adds that the
terminal probably did not send UTF-8 (on Windows, use Windows Terminal or
PowerShell 7); if it holds another quote mark such as `‘`, it asks for a
straight apostrophe.

It then signs the name with the node key and sends it to `discovery.url`
([discovery-index.md](discovery-index.md#seller-names)) and says the index may
take up to 10 seconds to show it (or, after `--clear`, to stop showing it).
Success lines name the index by its host, such as
`the index at discovery.gyblos.com`. Setting a name needs a seller the index
already knows, as for GitHub verification (`DISCOVERY_UNKNOWN_NODE` otherwise);
clearing does not. `--clear` signs an empty name, so the index stops showing
one. `--status` prints the name the index holds and when it was set, that there
is none, or that an index operator removed it (on an index without seller names
it ends with `DISCOVERY_HTTP_STATUS`). Index refusals end with the static code
in brackets. `DISCOVERY_STALE_CLAIM` means this computer's clock may be behind
(or wrong, when it is ahead) or a newer name was already sent;
`DISCOVERY_CLAIM_REJECTED` mentions the clock only when it is at least 3 seconds
ahead of the index. When the index's answer has a `Date` header, clock messages
add a gap of 2 seconds or more, in seconds up to 120, then in minutes, then in
hours. `DISCOVERY_PROFILE_HELD` means an index operator removed the name;
`DISCOVERY_HTTP_STATUS` on an index without the route says it does not take
seller names yet. Nothing is stored locally. The command prints public
identifiers only (NodeId, the name and the index host), never a key or the home
location. With Docker, run it as
`docker compose exec seller gyblos seller name "<name>"`.

### Docker

`compose.yaml` runs a seller from this checkout with its own Ollama, whose image
is pinned by digest. The host needs only Docker with Compose v2.17 or later. No
port is published, because Iroh connects outbound. The steps with the published
image are in
[Install by hand](https://docs.gyblos.com/en/sellers/manual-install); to build
the image from this checkout instead:

```sh
cp examples/seller-docker.toml config.toml
(umask 077; touch seller.env)
docker compose build
docker compose up -d ollama
docker compose exec ollama ollama pull qwen3:0.6b
docker compose run --rm seller setup --role seller --mint 4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU
docker compose run --rm seller tokenizer
docker compose run --rm seller gyblos doctor
docker compose up -d
docker compose exec seller gyblos seller status
```

Doctor must end with `Result: READY` before `up -d`. Status reports
`Result: RUNNING` once the seller serves. `docker compose logs -f seller`
follows its output, and `docker compose stop seller` sends SIGINT and waits up
to 120 s for withdrawal.

> **Warning:** `docker compose down -v` deletes the `gyblos` volume, and with it
> the seller's keys and journals. This cannot be undone. Back up the volume
> first, or use `docker compose down` without `-v`, which keeps it.

How `compose.yaml` is built:

- The image (`Dockerfile`) holds the node and the `gyblos` CLI, runs as the
  unprivileged `node` user and has no engine. Its commands are `start` (the
  default), `gyblos ...`, `setup ...` and `tokenizer`. It sets
  `GYBLOS_HOME=/data`, `GYBLOS_CONFIG=/config/config.toml` and
  `GYBLOS_CONTAINER=1`.
- Keys, journals, the public sequence and the tokenizer live in the `gyblos`
  volume (`/data`). `config.toml` is mounted read-only at `/config/config.toml`
  and must exist before the first `up`; compose refuses to create it.
  `seller.env` holds any `api_key_env` variables and the optional
  `GYBLOS_RELAY_TOKEN`. It may be empty; it is ignored by git; keep it
  mode 0600.
- The Ollama engine accepts only a literal loopback URL, so the seller shares
  the Ollama container's network namespace (`network_mode: service:ollama`).
  Ollama listens on `127.0.0.1:11434` there, and the example offer points to it.
  Do not publish its port or set `OLLAMA_HOST=0.0.0.0`. A restarted Ollama
  container gets a new namespace: compose restarts the seller with it, but after
  Ollama restarts on its own (a crash), run `docker compose restart seller`.
- The seller runs with `init: true`, so a stop signal reaches it even during
  startup, and with `stop_grace_period: 120s`.
- The seller container has `mem_limit: 2g` and one CPU, because startup needs
  1.5 GiB of headroom in its own cgroup above the seller itself. Ollama's model
  memory counts in its own container. The host needs cgroup v2, and startup also
  checks 1.5 GiB of available memory on the host or Docker Desktop VM. Both are
  0.5 GiB for a loopback `openai` engine.
- A remote engine (an OpenAI- or Anthropic-compatible URL) needs no Ollama
  service: point the offer at it, put its `api_key_env` variable in `seller.env`
  and remove `ollama` and `network_mode` from the compose file.
- After you edit `config.toml`, run
  `docker compose up -d --force-recreate seller`; a plain `up -d` does not apply
  the edit.

#### Install script

`install.sh` sets up the same seller from a signed release, without a checkout.
The operator steps are in the
[seller handbook](https://docs.gyblos.com/en/sellers/beta-guide); this section
describes what the script does. `https://gyblos.com/install.sh` redirects to the
copy attached to the latest GitHub release
(`https://github.com/Gyblos/gyblos-node/releases/latest/download/install.sh`).

Subcommands: `sh install.sh` installs or updates, then on a terminal finishes
onboarding; `publish` and `unpublish` set `publish` in the installed
`config.toml`; `update` downloads and runs the latest release's installer.

Without a network option, `sh install.sh` installs a new seller home on mainnet
(open seller registration and no independent security audit; see
[Network](configuration.md#network)). An existing home keeps its network: one
whose `config.toml` says `network = "devnet"`, or that has seller files but no
`config.toml` and no mainnet `seller/role.json`, stays on devnet, including
`update`, `publish` and `unpublish`. A home with a mainnet `seller/role.json`
but no `config.toml` stops the install, also with `--network devnet`. A
`config.toml` that names no network stops the install unless `--network` is
given, and one whose network line the installer cannot read (anything but
`network = "mainnet"` or `"devnet"` under `[node]`), or a `config.toml` that
cannot be read, stops it even with `--network`. With Docker, a volume that
already holds seller keys, in a folder without seller files, stops the install
even with `--network`. `--network devnet` installs a devnet test seller; a
devnet run on a mainnet home stops, including `publish` and `unpublish`.
`--network mainnet` is still accepted. Mainnet mode never reuses or converts a
home that is not already mainnet: it refuses a devnet, foreign or partial home,
and continues only in a home whose `config.toml` already says
`network = "mainnet"`, so a failed install or an `update` resumes there. A new
mainnet seller needs an empty folder (`GYBLOS_DIR` with Docker, `GYBLOS_HOME`
with the packaged seller); with Docker the keys live in the `<folder>_gyblos`
compose volume, so a reused folder name reuses its keys (with no network option,
a kept volume and no seller files stops the installer until you pass the network
of those keys). The installer writes `network = "mainnet"` into `config.toml`
and creates fresh seller keys with the mainnet USDC mint (`MAINNET_USDC` in
`packages/config/src/network.ts`) before any key exists, and states that a
dependable mainnet RPC is required — set `GYBLOS_RPC_URL` in the run's
environment (with Docker the installer writes it into the private `seller.env`,
updating the saved value on a rerun; the packaged seller's setup reads it from
the environment directly), and a rerun on a home that already has seller keys
saves it as the seller's RPC through `gyblos seller rpc set`, which reads the
variable in scripts — or run `gyblos seller rpc set` on the installed seller.
Registration, funding and every signing step stay interactive and explicit, with
real SOL. `update` keeps the network of the install it updates.

With Docker, it:

- writes `compose.yaml` (this repository's, with the published image),
  `config.toml` (`examples/seller-docker.toml`) and `seller.env` into
  `~/gyblos-seller` (mode 0700; `GYBLOS_DIR` changes it);
- pulls the images and the model, creates the seller keys with the network's
  USDC mint, downloads the tokenizer and runs `gyblos doctor`;
- starts the seller only when doctor is `READY`.

On a terminal, an unpublished seller then finishes onboarding, asking before
each step: it runs `gyblos seller register` in the container, then asks to
publish. A failed or declined step prints how to continue, and a rerun picks up
where it stopped. With `GYBLOS_GUIDED=0`, or without a terminal, it prints the
steps instead (fund the owner with SOL, `gyblos seller register`,
`sh install.sh publish`). `GYBLOS_TERMINAL` names another answer source; tests
use it.

Behavior worth knowing when you change the script:

- **Reruns.** Rerunning resumes a failed install and updates the seller.
  `config.toml`, `seller.env` and `compose.yaml` are kept, except that a seller
  `image:` from `ghcr.io/gyblos/seller` moves to the installer's release. Any
  other image is the operator's own build and stays. It then recreates the
  seller with the current files.
- **Pinned image.** `DEFAULT_IMAGE` pins one release by version and digest
  (`ghcr.io/gyblos/seller:<version>@sha256:<digest>`). The release workflow sets
  it in the copy attached to each release; the copy in this repository keeps an
  earlier pin. `GYBLOS_IMAGE` overrides it.
- **Mode.** `GYBLOS_MODE` is `docker` or `native`. The default is an existing
  install's mode, else Docker when it runs (see
  [Without Docker](#without-docker)).
- **Update.** `sh install.sh update` downloads the latest release's
  `install.sh`, `install.sh.sha256` and `install.sh.sigstore.json`, checks the
  checksum and requires cosign 3 or later to verify the installer's release
  signature: unlike the packaged seller, the installer has no checksum pinned in
  advance, so it must be signed. Install it with `brew install cosign` on macOS,
  `sudo apt install cosign` on Debian testing or unstable (Debian 13 ships 2.5.0
  and Ubuntu 24.04 none), the `.rpm` from
  [cosign's releases](https://github.com/sigstore/cosign/releases/latest)
  checked against `cosign_checksums.txt` on Fedora and RHEL, or
  `go install github.com/sigstore/cosign/v3/cmd/cosign@latest` anywhere else;
  check that `cosign version` reports 3 or later. An update it cannot verify
  stops, naming the missing or too old cosign, and `GYBLOS_REQUIRE_SIGNATURE=0`
  updates without that check. It then renames the new installer over this one
  (or writes `install.sh` in the install directory when this one is not a
  writable file) and runs it with the same `GYBLOS_DIR`. An installer pinning
  the same image runs again, which completes an update that stopped halfway.
- **Publish.** `publish` and `unpublish` rewrite the installed `config.toml` in
  place (so the container's bind mount keeps working), validate it and recreate
  the seller. An invalid result or an interruption restores the file.
- **Relay token.** It asks for none: the Gyblos relays admit every client. It
  always writes `seller.env` (mode 0600), holding only a comment unless
  `GYBLOS_RELAY_TOKEN` is set. A set token is validated and written only to
  `seller.env`, never printed. A malformed value in `GYBLOS_RELAY_TOKEN` stops
  the installer: unset it, or replace it with a relay token; never use a buyer
  API key.
- **Update check.** Release builds set `GYBLOS_VERSION` in the image.
  `gyblos seller status` then asks GitHub for the latest release (one bounded
  HTTPS request that sends nothing about the seller) and, when it is newer, ends
  with an `Update:` line. Every other `gyblos seller` and `gyblos buyer` command
  prints the same line on stderr, and the running daemon writes it to its log;
  they ask at most once a day and keep the answer in `update-check.json` in the
  home. `GYBLOS_UPDATE_CHECK=0` turns all of them off. A build without
  `GYBLOS_VERSION` checks nothing, and `gyblos --version` prints the version.
- **One-command update.** `gyblos seller update` (`gyblos buyer update` for the
  buyer) updates a native install in place. For a home installed by `install.sh`
  it downloads the latest release's installer with its checksum and signature
  bundle, checks the checksum, requires cosign 3 or later to verify the
  signature (install it as the Update bullet above explains), and runs it for
  the same `GYBLOS_HOME` and network, unguided. It refuses an installer it
  cannot verify unless `GYBLOS_REQUIRE_SIGNATURE=0`. It then confirms that
  `app/current` is the new release. For an npm install on macOS or Linux it runs
  `npm install -g gyblos@VERSION`, confirms the installed version with `npm ls`
  and restarts an installed service. Windows locks a running npm install, so
  there and inside the seller container it only prints the steps (on Windows:
  stop `gyblos`, run `npm install -g gyblos@latest`, start it again; for Docker,
  `sh install.sh update` on the host).

#### Image signature

The release workflow (`.github/workflows/release-seller-image.yml`) builds and
signs every release keyless with its GitHub OIDC identity. There is no
long-lived signing key, and each signature is recorded in the public Sigstore
log with this repository and workflow name.

With cosign 3 or later installed, the installer verifies a
`ghcr.io/gyblos/seller` image before pulling it (identity `RELEASE_IDENTITY`,
issuer `RELEASE_ISSUER` in `install.sh`) and stops on a bad signature. Without
cosign, or with an older one, it says the check was skipped; integrity then
rests on HTTPS and the digest the installer pins. The check reads the seller
image from `compose.yaml`, and the installer names any override file or
`COMPOSE_FILE` it does not cover.

With `GYBLOS_REQUIRE_SIGNATURE=1`, each of those cases (no cosign, an older one,
a non-Gyblos image, an override file or `COMPOSE_FILE`) stops the installer
before anything is pulled. That check stays permissive by default because the
pinned digest already fixes the image bytes; strict mode matters most with
`GYBLOS_IMAGE` or a moving tag. The installer's own signature is a separate
check and is required by default, as described under Update above.

The compose file the installer writes pins the `ollama/ollama` engine by digest
beside its version (`ollama/ollama:<version>@sha256:<digest>`), so a repointed
tag cannot change the engine that reads every prompt and response.

To verify an image by hand:

```sh
cosign verify ghcr.io/gyblos/seller:<version>@sha256:<digest> \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github\.com/Gyblos/gyblos-node/\.github/workflows/release-seller-image\.yml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$'
```

The same workflow signs the installer attached to a release; its Sigstore bundle
and SHA-256 are attached next to it. Name the release so both files come from
the same one:

```sh
base=https://github.com/Gyblos/gyblos-node/releases/download/v<version>
curl -fsSL -O "$base/install.sh" -O "$base/install.sh.sigstore.json"
cosign verify-blob install.sh --bundle install.sh.sigstore.json \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github\.com/Gyblos/gyblos-node/\.github/workflows/release-seller-image\.yml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$'
```

Replace `<version>` with the release version and `<digest>` with the image
digest.

#### Without Docker

A release's `install.sh` installs the packaged seller of the same release on
macOS Apple Silicon or Linux (x64, arm64, glibc) when Docker does not run for
this account, or with `GYBLOS_MODE=native`. It says so when Docker is installed
but not usable. Intel Macs and musl Linux are told to use Docker, and Windows to
use [npm](#windows). With Docker running, a new install uses Docker; on Apple
Silicon it notes that Docker cannot use the Mac's GPU. An existing install keeps
its mode.

- It downloads `gyblos-<version>-<target>.tar.gz` and its `.sigstore.json` from
  the release, checks the SHA-256 the installer pins (`NATIVE_SHA256_<TARGET>`)
  and, with cosign, the release signature. It unpacks the archive into
  `~/.gyblos/app/` beside the previous release, on the same file system and
  marked complete, so an interrupted download is fetched again. Once doctor
  passes it points `app/current` at it and links `~/.local/bin/gyblos`. The
  release it replaced stays for rollback, also across reruns.
- It uses the machine's own Ollama at `127.0.0.1:11434` and never installs it.
  When Ollama does not answer, it says how to install and start it and stops; a
  rerun continues. It pulls the model with `ollama`.
- It writes `config.toml` and `seller.env` into `~/.gyblos` (`GYBLOS_HOME`
  changes it), creates the keys, downloads the tokenizer, runs `gyblos doctor`
  with `seller.env` and installs the user service
  (`gyblos seller service install`). It replaces an earlier service, so a rerun
  or update runs the current release.
- Registering, `publish`, `unpublish` and `update` work as with Docker, with
  `gyblos` in place of `docker compose exec seller gyblos`. `publish` restarts
  the service, and `update` compares the pinned `NATIVE_VERSION`.

#### Windows

Windows has no install script. The seller is installed with
`npm install -g gyblos`, as in the [npm package](#npm-package) section, on
Windows x64. The home is `%USERPROFILE%\.gyblos` (`GYBLOS_HOME` changes it).

The seller runs in the foreground: run `gyblos seller start` in a terminal you
keep open, and it runs only while that terminal stays open. There is no
background service on Windows: `gyblos seller service` (install, uninstall and
restart) is supported on Linux and macOS only, and reports
`SERVICE_PLATFORM_UNSUPPORTED` on Windows.

A Windows seller installed with the earlier installer may still have the
scheduled task `Gyblos\Seller-<id>`, which starts it at logon. Find `<id>` with
`schtasks /Query /FO LIST | findstr /i Gyblos`, run
`schtasks /End /TN "Gyblos\Seller-<id>"` and
`schtasks /Delete /TN "Gyblos\Seller-<id>" /F`, then check that no `node.exe`
runs `gyblos`: in PowerShell, run
`Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Select-Object ProcessId,CommandLine`
and look for `gyblos` in the output.

`gyblos seller init` writes `network = "mainnet"`, so these steps set up a
mainnet Windows seller; set a mainnet RPC with `gyblos seller rpc set` before
registering. For a devnet test seller, use a new empty folder, because a folder
keeps the mint it was set up with: set `GYBLOS_HOME` to that folder, run
`gyblos seller init`, change `network = "mainnet"` to `network = "devnet"` under
`[node]` in `config.toml`, and run
`gyblos setup --role seller --mint 4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`
instead.

Ollama, the keys, the tokenizer, doctor, registering and `publish` work as in
[Without Docker](#without-docker). The `--network` option is part of
`install.sh` only; the Windows npm install does not take it. Updates are
described in the npm package section.

#### npm package

The same packaged sellers are published to npm. `npm install -g gyblos` installs
a small `gyblos` wrapper and, as an optional dependency, only this machine's
`@gyblos/seller-<target>` (macOS arm64, Linux x64 and arm64 glibc, Windows x64).
That package is the release archive with its own Node runtime, so the seller
never runs on the user's Node; npm installs the pinned iroh binding as its
dependency.

Then run `gyblos seller init`,
`gyblos setup --role seller --mint EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`
(the mainnet mint that matches `seller init`; for devnet, the devnet mint and
`network = "devnet"`), `gyblos tokenizer`, `gyblos doctor` and
`gyblos seller service install` (Linux and macOS; on Windows run the seller in
the foreground, see [Windows](#windows)), with the machine's own Ollama as in
[Without Docker](#without-docker). `gyblos seller status` says to update with
`gyblos seller update`, which runs `npm install -g gyblos@VERSION` and restarts
the service on the new code (a service from an nvm-managed Node follows that
Node version). On Windows it says to stop `gyblos`, run
`npm install -g gyblos@latest` and start it again, because Windows locks the
running seller. On Linux and macOS, a service that still starts the seller
through the removed `gyblos start` command or the retired pre-`bin.ts` checkout
entry is flagged by `gyblos seller status`, and `gyblos seller service restart`
refuses it, or a definition it cannot read, with `SERVICE_OUTDATED`; reinstall
it (uninstall, then install with the same `--memory` and `--cpu`). An npm update
names the same reinstall path instead of restarting such a service. A checkout
service left on the retired entry cannot start from the missing file when the
service manager next starts it: launchd keeps retrying it and systemd stops
restarting it after its start limit.

`npx gyblos` runs commands, but the service refuses to run from a temporary
cache (npx, pnpm dlx, bunx).

`pnpm build:npm --version <v>` packs the npm packages from `pnpm build:native`
archives of the same version.

#### Releasing the seller image

A release is a version tag on a commit of `main`. The release workflow
(`.github/workflows/release-seller-image.yml`) then publishes everything;
nothing is committed to the repository:

1. `scripts/release-image.sh` builds the tagged commit alone (`git archive`) for
   amd64 and arm64, pushes `ghcr.io/gyblos/seller:<version>` and `:<commit>`,
   signs the digest and verifies that the signature names this workflow at this
   tag. It refuses a commit outside `main`, an existing version and any run
   outside the workflow.
2. `scripts/release-native.sh` builds and signs the
   [packaged sellers](#building-the-packaged-seller).
3. `scripts/publish-installer.sh` pins a copy of `install.sh` to that image and
   to the packaged sellers (`scripts/pin-installer.sh`), signs it keyless, and
   creates the GitHub release with the installer, its SHA-256 file and Sigstore
   bundle, and the packaged sellers. Only a version newer than the latest
   release by semantic-version precedence (`scripts/semver-newer.ts`) becomes
   latest, which is what `https://gyblos.com/install.sh` serves, and moves the
   `:beta` tag. An older line's patch never replaces either. Releases are never
   marked pre-release, because GitHub's latest download skips those.
4. The `desktop` job runs `desktop-packages.yml` with the tag: it packages the
   desktop app, signed when the secrets in
   [desktop-signing.md](desktop-signing.md) exist, and attaches the packages and
   their `.sha256` files to the release. The release is titled
   `Gyblos <version>`, and its notes list the desktop files, the seller
   installers and how to verify checksums and signatures.
5. When enabled, the `npm` job publishes the [npm packages](#npm-package) with
   provenance. A version already on npm is skipped, and `latest` moves only to a
   newer version.

Push one release tag at a time: a newer pending run replaces an older pending
one. If only the `publish` job fails, re-run that failed job.

The package is public, so the image exposes the node's source. Cutting a release
and the one-time repository setup are a maintainer procedure kept outside the
repository.

#### Building the packaged seller

The packaged seller (for installs without Docker) is a folder with its own Node
runtime, so the seller's machine needs no checkout, pnpm or Node:

| Path                   | Contents                                                   |
| ---------------------- | ---------------------------------------------------------- |
| `bin/gyblos`           | Launcher: sets the packaged mode and runs the bundle.      |
| `runtime/node`         | The official Node release binary (and its `LICENSE`).      |
| `lib/gyblos.mjs`       | One bundle of `apps/node/src/bin.ts` and its dependencies. |
| `lib/node_modules/...` | The iroh binding for the target (the only native module).  |

To build it:

```sh
pnpm build:native --version 0.1.0-beta.8 --target darwin-arm64 --target linux-x64 --target linux-arm64
```

Targets are `darwin-arm64`, `linux-x64` and `linux-arm64` (glibc), and
`win32-x64`, whose folder has `bin/gyblos.cmd` and `runtime/node.exe` (Node's
Windows zip, unpacked with `unzip`). Intel Macs and musl Linux keep Docker. Each
archive, `dist/native/gyblos-<version>-<target>.tar.gz`, comes with a `.sha256`.
The build checks the Node archive against the SHA-256 pinned in
`tooling/native-build.ts` and the iroh binding against `pnpm-lock.yaml`.
`--node "$(command -v node)"` reuses this machine's Node and installed binding
for a local build of this machine's target, with no download.

The packaged seller keeps its home and `config.toml` in `~/.gyblos` and runs as
`gyblos seller start`; `gyblos seller service install` makes the service run the
launcher.

## Buyer

The packaged release (the npm package and the native archives) runs the local
buyer as `gyblos buyer <command>`; from a checkout the `pnpm buyer*` scripts run
the same commands. The
[desktop app](https://docs.gyblos.com/en/buyers/desktop-app) runs the same buyer
for people who do not use a terminal.

Prerequisites: Node.js 24.22.1 or later and the pinned pnpm, with dependencies
installed.

```sh
pnpm buyer:init
pnpm gyblos buyer login
pnpm buyer:chat
```

1. `buyer:init` creates the buyer identity with the mainnet USDC mint (devnet
   USDC with `--network devnet`) and saves `config.toml`. By default it accepts
   free quotes from any seller registered in the index. See
   [buyer-init.md](buyer-init.md).
2. `gyblos buyer login` signs in with GitHub, which chat requires.
3. `buyer:chat` starts its own local buyer on an ephemeral port and opens a
   terminal chat. It prints the model, the mode (`automatic (free quotes only)`
   or `automatic (free or paid by signed quote)`) and the spending limit, then
   streams each answer. It keeps confirmed turns in memory and sends the whole
   conversation with each question; nothing is written to disk. `/new` starts a
   new conversation, `/exit` quits, and `/settle` closes the reusable payment
   session when one is configured. See
   [payment-sessions.md](payment-sessions.md#terminal-conversation-history).

To serve OpenAI- and Anthropic-compatible clients instead, run one of these
endpoints on `127.0.0.1:4031`:

| Command           | What it executes                                                         | Token                | Concurrency                                                                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------ | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm buyer`      | Free or paid, chosen from each verified signed quote within the ceilings | `api-token` required | One per sequential channel, up to two across [sellers](payment-sessions.md#multiple-sellers), or the negotiated [concurrent window](payment-sessions.md#concurrent-block-sessions) |
| `pnpm buyer:free` | Free quotes only; loads no wallet signer, tokenizer or RPC               | `api-token` required | Up to two at once, each on a different seller                                                                                                                                      |

Both use the same `config.toml`. The `pnpm buyer*` scripts run `gyblos buyer`
with a subcommand. Its subcommands are `start`, `free`, `chat`, `init`, `setup`,
`auto`, `budget`, `agent`, `withdraw` and `sellers`; `budget` has no script of
its own. `sellers` lists the configured and discovered sellers (`--model`,
`--json`), and `chat`, `start` and `free` accept `--seller <nodeId>` and
`--no-auto-channel` (`chat` also `--json`, one result document per turn on
stdout and the conversation on stderr; `start --seller <nodeId> --prepare` opens
that seller's channel before the first question; with `chat` and `start` also
take `--accept-price-change` to accept a seller's price rise, see
[payment sessions](payment-sessions.md)). The packaged release runs the same
commands as `gyblos buyer <command>`, with its home in `~/.gyblos`.
`pnpm gyblos buyer --help` lists them; `pnpm buyer --help` does not, because
that script already passes `start`. Client setup, formats, tools, coding agents
and errors are in
[Connect your coding tools](https://docs.gyblos.com/en/buyers/use-from-code).
`pnpm buyer:agent <opencode|pi|codex|claude>` prints (or with `--write` updates)
a coding agent's configuration for every model the buyer serves;
`--token-env <NAME>` names the variable holding the endpoint token. The command
asks the running buyer (`GET /v1/models`) for each model's context size, the
smallest one among the sellers it can use. `--context <tokens>` replaces that
size for every model. When the buyer is not running or knows no size, the
command says so and uses the same 8,192-token fallback as the desktop app. The
Claude Code settings leave out models below 16,384 tokens when another model
reaches it, because Claude Code answers "Prompt is too long" to everything with
less; the command names the models it leaves out. A model of unknown size counts
as 8,192 tokens. Claude Code's answer limit is at most half of its context.

The automatic buyer can also issue bounded API keys
([buyer-api-keys.md](buyer-api-keys.md)) and keep reusable payment sessions
([payment-sessions.md](payment-sessions.md)).

### Optional buyer config.toml and discovery

The buyer defaults to `GYBLOS_BUYER_TRANSPORT=auto`. See the
[routing rules](transports.md#buyer-routing-and-discovery) for verified origins,
explicit `iroh` or `https` modes, manual `[[sellers]]` settings (`https_origin`,
`iroh_available`) and limits on fallback.

`config.toml` in the buyer home (`$GYBLOS_HOME/buyer`, default
`.local/gyblos/buyer`) is the buyer's whole policy, in TOML (schema
`version = 1`). `buyer:init` writes a valid one; edit it by hand only for
settings the form does not cover. Unknown keys are refused, and every rewrite by
a command or the desktop app replaces the whole file, so comments you added by
hand are not preserved. An older `selection.json` beside it is converted once at
startup: the buyer writes `config.toml`, then renames the old file to
`selection.json.migrated` (never deleted); a malformed legacy file is reported
and left untouched. Money is written as decimal USDC strings (for example
`deposit_usdc = "1"`) and converted once to atomic units when the file is read;
the in-memory policy keeps atomic units. The file contains:

```toml
version = 1
pinned_node_id = "abababababababababababababababababababababababababababababababab"
quote_window_ms = 3000
failover = "safe"

[request]
reasoning = "off"
network = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"
asset = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"
max_tokens = 512
max_usdc = "0.01"
minimum_badge = "declared-usage"
retention = [ "none" ]

[request.selection]
model_id = "qwen3-0.6b"

[request.price_ceilings]
input_usdc_per_mtok = "0.02"
output_usdc_per_mtok = "0.08"
cached_input_usdc_per_mtok = "0.005"

[channels]
deposit_usdc = "1"
lifetime_ms = 85800000
withdraw_delay_seconds = 900

[discovery]
max_pages = 3

[identity]
rpc_url = "https://api.devnet.solana.com"

[routing]
on_busy = "reroute"

[[sellers]]
owner = "11111111111111111111111111111111"
node_id = "abababababababababababababababababababababababababababababababab"
relay_url = "https://relay.example/"
direct_addresses = []

[[models]]
id = "qwen3-0.6b"

[models.selection]
model_id = "qwen3-0.6b"
```

Under `[request.price_ceilings]`, the optional `cached_input_usdc_per_mtok` caps
the [quoted cache read rate](payment-sessions.md#cache-reads) in USDC per
million tokens. Omit it to use the input ceiling. A quoted decimal from `"0"` to
`input_usdc_per_mtok` is valid, including both endpoints.
`gyblos buyer auto off` preserves this setting. Editing the two Auto prices
keeps the saved ceiling or lowers it to the new input ceiling, whichever is
smaller.

Field meanings are unchanged from the former JSON: `request` selects the model
and caps each response, `sellers` lists trusted identity bindings (which must
come from an independent source, never the seller's own declaration; relay
origins must be configured, see [Relays](#relays)), `discovery` with
`open = true` admits any listed seller whose 8004 registry entry matches, for
free answers only ([discovery.md](discovery.md#open-discovery)) — the index
supplies availability hints only, see
[discovery.md](discovery.md#buyer-runtime-integration) for replay state,
pagination, cache lifetime and failures. `pinned_node_id` still passes every
filter (`PINNED_SELLER_IN_COOLDOWN` includes `cooldownUntil`). A `promo_code` is
sent only with quote requests to sellers whose owner signed it and only while it
verifies and has not expired; a seller that refuses it is asked once more
without it. `failover = "safe"` lets a free request whose seller dropped or
stalled after the prompt was sent, before any visible text, go to another
seller; `"never"` keeps it on one. `quote_window_ms` bounds how long a slow
seller can take (a quote wins as soon as it arrives). `[[models]]` serves
several models by name on the endpoint: `GET /v1/models` lists them with
`max_output_tokens` (when the sellers whose catalogs it knows list the model
only paid and the answer limit is the default 4,096: a quarter of the model's
context, at least 4,096 and at most 32,768) and `context_length`: the smallest
context its sellers list in their verified catalogs (configured sellers at the
buyer's own prices; with open discovery, also the index's free sellers), never
more than a request can carry, so a prompt sized to it fits whichever seller is
chosen. One read that finds it serves 30 seconds; the field is left out when no
seller's catalog can be read within 4 seconds. An unknown name gets 404
`FREE_BUYER_MODEL_NOT_FOUND`. Paid modes refuse to start unless every listed
model meets the paid limits. With open `[discovery]` and no `pinned_node_id` or
`[[sellers]]`, the endpoint also serves up to 64 models the discovery index
lists with an available seller, without any flag; `catalog_models = true` (a
root key that needs `[discovery]`) serves that list with any discovery. A
`[[models]]` name keeps its own selection, aliases and `max_tokens` and stays
listed even when the index does not list it; the other catalog models are added.
Configured names come first, in file order, so the first visible one stays the
default that Claude Code setup uses; with no configured names, the first served
name by name is. With a pinned seller (`pinned_node_id` or `[[sellers]]`) and no
`catalog_models`, the endpoint serves only its configured routes, or the single
request model when it has none. A key whose spending limit is `0` (Free only)
sees only the free ones, plus the `[[models]]` names the index does not list,
which only a free offer can answer. When `paid_auto` is on and `max_usdc` is
above `0`, the owner and a key with a limit above `0` also see the paid-only
models. A catalog name the caller cannot see gets the same 404 as an unknown
one, unless a route the caller can see answers to one of its OpenRouter
spellings. A bare model id such as `qwen3-0.6b` also names the variant that
carries it, when the index announces no other name with that id, served or not.
`buyer agent` lists the owner's view: the free models and, when `paid_auto` is
on and `max_usdc` is above `0`, the paid-only models. A paid-only model it lists
works only in a tool whose key has a limit above `0`; a free key gets the same
404 as an unknown name. It stops with an error when the catalog cannot be read,
or when no model is visible to the owner. Each model is named by its id, with
`:variant` and `@quantization` added when the seller sets them; a name that two
different selections produce is left out. The list is read from the index every
30 seconds at most, when a request needs it. A seller can leave the index while
it answers, so before a request for a model the list lacks gets the 404, the
buyer reads the list once more. It does so only 10 seconds or more after the
last reading, because the index repeats an answer for that long, and once
between two usual readings. The next usual reading keeps its time, or waits
until 10 seconds after the extra one. If the model is still missing, the buyer
waits until 1 second after the last reading and asks the index for the sellers
of that model only, because on some indexes a seller that renews its listing
leaves for a moment ([discovery.md](discovery.md#buyer-runtime-integration)). It
does this once for each name between two readings, with at most 8 index reads;
past that a name gets the 404 at once. A name nobody offers therefore gets its
404 about one second later than the reading, once. No seller is asked and
nothing is reserved before that. The model of a seller that answered a paid
question in the last 90 seconds, has a usable channel with this buyer and was on
the list in the last 10 minutes, stays in the list while the index does not show
it ([discovery.md](discovery.md#buyer-runtime-integration)). A reading has at
most 4 model reads at a time, and a read that does not finish within 30 seconds
is abandoned. A failed read keeps the last list, and a model whose own read
failed keeps its last route and announced names, unless a listing now claims its
name. After a failed read, the next read waits 5 seconds; with no list yet,
requests get 503 `FREE_BUYER_NO_OFFER` until a read succeeds. A request that
names no model gets the 404 with the names served: there is no default model.
With no model the caller can see, every name gets the 404. That 404 says "No
seller is offering this model right now; try again later or choose another
model." only when the index names no model, the buyer has no `[[sellers]]` and
no seller answered a paid question from it in the last 90 seconds. `[channels]`
is required for a positive `max_usdc` or with `paid_auto`; guided setup includes
a deposit of 1 USDC and a 23 hour 50 minute lifetime, and existing paid profiles
can [add the channel settings](payment-sessions.md#explicit-startup-policy).
Optional keys the example leaves out: `[request.selection]` also holds the
optional `variant` and `quantization`, `[request]` accepts `lowest_reasoning`
(omitted for none), `[channels]` accepts `automatic`, `when_exhausted`,
`continue_budget_usdc` and `max_channels` (1 to 16, 5 when omitted), a seller
accepts `manual_trust` and a signed `withdrawal`, `[discovery]` accepts
`base_url`, `open` and `paid_auto`, `[identity]` accepts `reuse_ms`,
`[[models]]` accepts `aliases` and `max_tokens`, and the file accepts an
optional `promo_code`. Root keys come before the first table, so
`pinned_node_id`, `catalog_models`, `quote_window_ms`, `failover` and
`promo_code` stay above `[request]`. `when_exhausted` is `"continue"` with
`continue_budget_usdc` (automatic recharge or same-seller replacement while the
deposits of channels still open stay within that limit), `"ask"` (one owner
confirmation per replacement), or `"stop"` (only channels already open; no new
deposit). With `"ask"` or `"stop"`, `continue_budget_usdc` only keeps the limit
for the next time you choose `"continue"`. An omitted key means `"continue"`
with no continue limit (your wallet balance is the limit) when the file is read,
without rewriting the file. The command-line buyer refuses to start from a
`[channels]` table that still sets `total_deposit_usdc` or `channel_id`, with a
message to remove that line; any buyer settings command rewrites the file
without it, and the desktop app removes it by itself when it starts the buyer.
`routing` optionally configures busy-seller handling.

The desktop app also records the prices of each listing you choose. When it
prepares a paid chat for a listing, the file gets one `[[confirmed_listings]]`
entry per owner, seller and model, with `owner`, `node_id`, `model_id`,
`input_usdc_per_mtok` and `output_usdc_per_mtok`. A negotiated cache rate
belongs to the signed quote. Choosing the same listing again replaces its
prices. The file keeps at most 256 entries: the desktop app does not record a
new listing once the file is full. The buyer refuses a file that lists the same
owner, seller and model twice. The command-line buyer (`chat` and `start`) and
the desktop app's Auto route write these entries too. For this run, `chat` and
`start` can use `--auto-price-ceilings` to authorize paid Auto within the
configured rates without reading or writing these rows. With
`--seller <nodeId>`, `--price-tolerance 5` allows up to 5% above each stored
rate without raising the baseline. Choose one option at most, including
`--accept-price-change`. See [payment sessions](payment-sessions.md).

With the default policy, the first price of a seller and model is written before
its question is sent. `start --prepare` writes it too, before any question. With
`--accept-price-change`, the first price and any accepted rise are written after
the question is sent. A write names the row it replaces, and the file refuses it
when that row has changed since the question read it, so two questions that
start together cannot both record a price: the refused one is not sent, or,
after it was sent, is not recorded. A full file refuses a question. An index
read that stopped before its last page refuses a first question unless
`--accept-price-change` is set.

How selection works: the buyer verifies catalog, presence and withdrawal
signatures and bindings, picks candidates, then asks for signed quotes in
parallel without sending the prompt. Seller snapshots have a 10-second
collection budget. A peer that times out does not discard healthy snapshots. If
a seller answers a catalog or presence query with `BUSY`, the buyer waits 250 ms
and retries the snapshot once on the same connection within that budget. A
second `BUSY` skips the seller for this pass without a cooldown. If no other
seller can answer, the question
[waits its turn](payment-sessions.md#when-the-selected-seller-is-busy). For a
pinned seller with `on_busy = "wait"`, it starts the bounded wait for that same
seller before any prompt is sent. A downgrade cannot win while an exact
candidate is pending. Quotes reserve no capacity. A seller that has not answered
when the window closes is cooled down like one that refused for a reason other
than being busy: it is not asked for 30 seconds while another seller can answer.
When no other seller can, each new question asks it once more before it fails,
so a seller that restarted answers the next question.

`selection-stats.json` beside it stores only local quote successes and failures,
latency, cooldown and nullable wait metadata, written by staged replacement with
mode 0600. It holds no prompts, offers or payment payloads.

### Free v2 buyer endpoint

`pnpm buyer:free` serves free quotes only. It needs the buyer role's public
configuration, `node.key` and `config.toml`. It does not load a wallet signer or
tokenizer, and it does not contact RPC. It enforces zero ceilings even if
`config.toml` allows paid quotes. `pinned_node_id`, retention filters and
configured relays still apply. A `promo_code` saved with `gyblos buyer code` is
sent with every quote request, but only to sellers whose owner signed the code
and only while the code verifies and has not expired, so promo-required free
offers and discounted offers apply the code's terms. Authenticate each request
with the [operator token](#endpoint-token), including model discovery.

Set `request.reasoning` to `"off"`, leave `request.lowest_reasoning` unset, and
set `request.max_tokens` to at most 32768 (default 4096, the sellers' default
answer limit; a seller refuses to quote above its own `free.max_output_tokens`).
At the default, a request to the endpoint may ask paid sellers for up to 32,768
tokens; any other value stays the limit for paid answers too.

If startup fails, it prints one sentence with what happened and the next step,
without a code. `gyblos buyer chat --json` also carries the reason in
`detail.reason` (`detail.code` is `FREE_BUYER_CONFIGURATION_REQUIRED`), for
example `BUYER_ROLE_MISSING` (run `gyblos buyer init`, or
`gyblos setup --role buyer` when the buyer settings already exist),
`BUYER_LOGIN_REQUIRED`, `SELECTION_CONFIG_MISSING` or
`SELECTION_CONFIG_INVALID`, `SELECTION_STATS_INVALID`,
`DISCOVERY_STATE_UNAVAILABLE`, `IDENTITY_STATE_UNAVAILABLE`,
`SELECTION_MAX_TOKENS_TOO_HIGH`, `SELECTION_REASONING_UNSUPPORTED`,
`BUYER_NODE_KEY_MISMATCH`, a relay code such as `INVALID_RELAY_TOKEN_LENGTH`,
`BUYER_PORT_IN_USE` or `BUYER_API_TOKEN_INVALID`. The latter means `api-token`
is invalid or unsafe. It must be a private 0600 regular file with one link,
owned by you and holding a valid token. The buyer never repairs that file
because the token might have been exposed. `BUYER_HIDDEN_VALUES_INVALID` means
`hidden-values.txt` is not a private 0600 file you own, or holds more than 256
values or one with fewer than 6 or more than 1,024 characters. No path or file
content is printed.

#### Endpoint behavior

The site's [integration guide](https://docs.gyblos.com/en/buyers/use-from-code)
covers the routes, request formats, tools, options and coding agents. These
details matter when you change or debug the endpoint:

- **Routes.** `POST /v1/chat/completions`, `POST /v1/messages`,
  `POST /v1/responses` and `GET /v1/models`. `POST /v1/messages/count_tokens`
  answers an estimate (about four bytes per token over system, messages and
  tools) without contacting a seller.
- **Reasoning.** Keep the configured default at `off`. For one terminal session
  use `gyblos buyer chat --reasoning low`. The buyer maps Chat Completions
  `reasoning_effort`, OpenRouter and Responses `reasoning.effort`, Messages
  `output_config.effort` and `thinking` to an offer level: `none` is `off`,
  `minimal` is `low`, `xhigh` and `max` are `high`. An effort wins over a
  budget; positive budgets through 1024, through 2048 and above 2048 select low,
  medium and high, and thinking without a budget selects medium. When no seller
  offers the level, the buyer uses the closest lower one, down to `off`, and
  never a higher one. An answer to a request that named a level carries the
  level used in `gyblos_reasoning_level`. Free and welcome-credit answers, and
  the catalog's Qwen3 models, `qwen3.6-35b-a3b`, `qwen4-35b-a3b` and
  `deepseek-v4.1-flash-1214` (whose tokens the buyer recounts), always use
  `off`. A quote above the level asked for fails before payment.
  `GET /v1/models` reports `reasoning_levels` from reachable verified offers.
  Reasoning is billed output, returned separately in Chat Completions
  `reasoning`, Messages thinking blocks and Responses reasoning summaries.
  `reasoning.exclude` and Messages `thinking.display: "omitted"` keep it out of
  the answer. Masking applies to both streams; stop sequences cut only the
  answer. Only the answer enters CLI history.
- **Cache usage.** When both peers
  [agree to cache accounting](payment-sessions.md#cache-reads), free, welcome
  and paid answers can carry a validated `cachedInputTokens` count, even without
  a separate cache rate. The total input includes these tokens. Zero means the
  engine reported no reads. An omitted count means unknown. For a completed paid
  answer without a cache price or valid count, regular input pricing applies.
  Free offers stay free. In Chat Completions read
  `usage.prompt_tokens_details.cached_tokens`. Responses uses
  `usage.input_tokens_details.cached_tokens` and omits the details when
  unreported. Messages separates `usage.cache_read_input_tokens` from
  `usage.input_tokens`. Add them for the total in that format. The command line
  prints the count when known. With `gyblos buyer chat --json` look for
  `data.usage.cachedInputTokens`.
- **Request bounds.** A conversation holds at most 1024 messages and 1 MiB of
  text; above 256 KiB only a paid seller can answer it
  ([long conversations](payment-sessions.md#long-conversations)). A body
  declared larger than 2 MiB gets a 400 before it is read; a larger streamed
  body gets the same 400 once it passes the limit. Both are answered as a full
  context and close the connection. Requests must send
  `Content-Type: application/json`.
- **History tolerance.** In the Chat Completions format, prompt-cache marks
  (`cache_control`) on messages and text parts, and another provider's reasoning
  (`reasoning`, `reasoning_content`, `reasoning_details`) on a message are
  ignored, never sent to a seller. A `system` message later in the conversation
  is added to the leading instructions, as the Anthropic format does, instead of
  being refused; the Responses route keeps it in place as user text.
- **Input limit.** Messages, tools and the JSON schema of the answer together
  may hold 256 KiB. More is answered as a full context before any seller is
  asked, so Claude Code, OpenCode and Pi compact. Codex does not compact on that
  error during a task, so its profile sets `model_auto_compact_token_limit` to
  40,960 tokens, which stays under the limit up to 6.4 bytes per token
  (`AGENT_SETUP.codexCompactTokens`), or to what the model's context leaves for
  input if that is less.
- **Request fields.** `REQUEST_FIELDS` in `packages/buyer/src/chat-fields.ts` is
  the one list of fields for the three formats. Each is honored, is sent to a
  seller whose offer lists it (preferred or required), has no effect, is
  accepted without being applied, or is refused with a 400; a field that is not
  listed is refused. The error names the field only when the name, or each part
  of a nested name, is 1 to 64 ASCII letters, digits or underscores.
  `tests/docs-request-fields.test.ts` compares the table on the site with it.
  One tool call at a time travels in the signed request as
  `options.parallel_tool_calls: false`, from `parallel_tool_calls: false` or
  from `disable_parallel_tool_use: true` inside `tool_choice`. The seller stops
  its engine at a second call, and the buyer refuses to sign for more than one.
  Without tools, as in Codex's compaction, or with a tool choice of `none`, it
  asks for nothing.
- **JSON output.** `packages/buyer/src/chat-json.ts` reads `response_format`,
  `text.format`, `output_config.format` and `output_format` into the signed
  `options.response_format`. A schema is at most 64 KiB and needs a name like a
  tool's, except in Messages, which has none. When an answer that asked for JSON
  ends with `stop` and does not parse, `broken-json-sellers.ts` remembers its
  seller for one hour, in memory only. The answer is delivered and paid. The
  buyer does not check the schema.
- **Tool limits.** At most 128 tools; a name is 1 to 64 letters, digits, `_` or
  `-` and unique; an input schema is at most 64 KiB. More than 128 tools is
  refused for the whole list; the other limits name the tool by its index
  (`tools[3]: ...`). A description longer than 8 KiB is shortened to fit rather
  than refused.
- **Browser isolation.** Invalid UTF-8, requests with an `Origin` header and
  other content types get 400, and a foreign `Host` gets 421, so a web page
  cannot reach the endpoint. There is no CORS.
- **Responses API.** It is stateless: `store` must be false, and
  `previous_response_id`, custom or other provider tools, and audio or file
  parts are refused with a 400 that names them. For Codex sessions, the
  `web_search` tool, `namespace` tool groups, `reasoning` and `web_search_call`
  records from another provider are left out, and images become a short
  `[image omitted ...]` text. A `temperature` or `top_p` other than 1, one tool
  call at a time and a JSON `text.format` need a seller whose offer lists them.
  A failure after the stream starts is `response.failed` with code
  `invalid_prompt` and the Gyblos code in `gyblos_code`. A conversation larger
  than the network carries, or one a seller refuses as too long, gets
  `context_length_exceeded`. Codex then drops its oldest items until its
  compaction request fits; a history that does not start with a user message
  gets `[conversation continues]` as its first one.
- **Context fit.** Before sending, the buyer lowers `max_tokens` to what fits in
  the chosen seller's advertised context, estimating four bytes per token of the
  conversation and tools; the answer then ends with finish reason `length` if it
  runs out. A seller that would leave less than 256 tokens (or less than the
  requested limit, if smaller) for the answer does not receive the prompt, and
  the buyer tries another seller, on the free route, through a session and with
  an API key alike. Offers that meter declared usage are fitted with the same
  count their seller admits by (`DECLARED_METER`). When no seller can hold the
  conversation, when a seller refuses it as too long before answering, or when
  it is over this endpoint's own size or message count, the error is a 400 that
  coding agents read as a full context: in the OpenAI format `code` is
  `context_length_exceeded` (the Gyblos code in `gyblos_code`) and the message
  says the request exceeds the maximum context length; in the Anthropic format
  the message starts with `prompt is too long`. OpenCode and Claude Code then
  compact the conversation instead of stopping. A network where every fitting
  seller is cooling down still answers 503 with `Retry-After`.
- **Status codes.** 400 for an invalid request or one beyond the quote's limits,
  413 when an answer is over the size limit before any of it was returned, 429
  when the local admission queue is full (safe to retry), 503 when no seller
  could take the request, 504 when the deadline expires. Expiry in the local
  queue sets `gyblos_never_sent: true` and is safe to retry. On a paid request,
  once the paid route has started (after preflight and channel checks) a
  deadline expiry answers 504 `PAID_EXECUTION_TIMEOUT`; a deadline before the
  paid route starts still answers `FREE_BUYER_TIMEOUT`. `gyblos_never_sent` is
  true only when it is proven that no seller got the question. The buyer may
  already have prepared or opened the channel: those messages do not carry the
  question. A question that was sent, or whose state is unknown, gets
  `gyblos_never_sent: false`. An unexpected failure returns 500. Whenever the
  prompt may already have reached a seller, or the request is the caller's
  fault, the error carries `x-should-retry: false`. The exception is a busy
  seller whose refusal the buyer proved uncharged: see
  [payment sessions](payment-sessions.md#buyer-routing). Clients that retry 5xx
  on their own must check it: a retry would resend the prompt, possibly to
  another seller.
- **Proved uncharged.** `gyblos_uncharged: true` is present only when the buyer
  established the failure itself and this question cost nothing: a channel that
  did not open, was refunded or is not confirmed yet, a channel or limit the
  buyer checked before sending, or a question that the seller declined, or
  refused as busy, for which the buyer had approved no payment. It speaks of the
  question, not of a channel deposit, which `code` describes. Without the field,
  `code` may only repeat what the seller said, and the desktop app says nothing
  for it about a deposit, a refund, a charge, a limit or a closed channel.
- **Refusals.** `FREE_BUYER_INVALID_REQUEST` (400) names the field in
  `error.param` and says why in `error.message`, using fixed text or the
  operator's own limits, never the prompt. In the Anthropic format errors take
  that API's shape and carry the same `code`.
- **Seller failures.** When a seller's engine fails after it accepted the
  request, the code is `FREE_EXECUTION_SELLER_CANNOT_CONTINUE` and
  `error.reason` is `quota_exhausted`, `rate_limited`, `engine_unavailable`,
  `engine_interrupted`, `engine_timeout` or `engine_invalid_response`. Before
  the first token this is a 503 JSON error; mid-stream it is the final SSE error
  event, with `error.usage.completion_tokens`. The buyer does not retry it. For
  `engine_timeout` the message says the seller was too slow: before any text,
  too slow to read a request this size (send it again to try another seller, or
  shorten the conversation); after text, too slow to finish. This holds in the
  OpenAI, Anthropic and Responses formats, for a JSON error and for a stream's
  last event. `FREE_EXECUTION_ENGINE_UNAVAILABLE` is the refusal before
  generation.
- **Diagnostics line.** When a seller drops out of a selection, the buyer prints
  one stderr line:
  `FREE_BUYER_SELLER_FAILED <first 8 hex of the NodeId> <phase> <code>`, with
  phase `identity`, `connect`, `discovery`, `quote` or `timeout`. It carries no
  address, key or error text.
- **Streaming.** Fragments are provisional until a verified terminal and a clean
  end of the Iroh stream. A failure after SSE starts sends a static error and
  closes without `[DONE]` or `message_stop`. A disconnect or deadline cancels
  execution.
- **Failover.** Before the prompt is sent, a failed seller is excluded and
  selection repeats. With `failover: "safe"`, a seller that dropped or stalled
  after the prompt was sent, before any visible text, also triggers a resend: at
  most two resends per request, each counted against the failed seller. An error
  the seller answered itself (busy, caps, engine failure), a refused request or
  a client that left is never resent, with one exception: an engine that refuses
  a request that carries options. The same seller is then asked once more
  without the options that are only preferred, or another seller is asked when
  one is needed, inside the same two resends. With `"never"` nothing is sent
  again, and for ten minutes questions to that seller leave out the preferred
  options that it refused. Otherwise no seller runs twice in one request, and
  visible text is never restarted.
- **Concurrency.** `buyer:free` runs up to two requests at once, each on a
  different seller, because a seller serves one request per buyer at a time.
  When every candidate is busy with this buyer's other request, the new request
  waits for one to be handed back (an agent often sends a title and its main
  request together), then runs on it. More requests wait in line
  ([Questions in line](payment-sessions.md#questions-in-line)).
- **Seller preference.** The buyer remembers which seller served a conversation
  (by a digest of its model, system text and first user message, for the last
  256 conversations, in memory only). That seller stays a candidate while
  competitive, and another seller's quote waits up to 500 ms for it. A seller
  that fails while executing weighs less in later selections.
- **Background refresh.** While the buyer runs, it keeps the last 8 sellers that
  won a selection in the last 10 minutes warm, one at a time, starts none while
  a selection is quoting, and cancels a catalog and presence read in flight when
  a selection starts, so the seller's single control connection is free for the
  quote. It reads a seller's registry binding again in the last minute of the
  identity reuse window, then, while the seller is still admitted, its catalog
  and presence about 60 seconds into a 90-second presence (before the 15-second
  margin). These are the same reads and checks a request makes; no reuse window
  gets longer. A failed background read costs the seller nothing: no cooldown,
  no failure count, and a kept identity binding stays usable for the rest of its
  window. The seller is dropped from the refresh, and the next request reads
  inline once a reuse ends.
- **Identity.** The buyer checks each seller's 8004 registration again after
  quoting, before admitting the winner; no earlier identity decision is reused.
- **Privacy.** No prompt or response is written to logs, journals or selection
  metadata. The seller that answers can read the prompt: free does not mean
  private or verified.

### Paid v2 buyer endpoint

`pnpm buyer` (the automatic buyer, also used by `buyer:chat` and the desktop
app) verifies each signed quote and executes it accordingly. A quote with both
prices zero runs free, with no payment transaction. A quote with a positive
price opens a payment channel, within the `config.toml` ceilings. A positive
`request.max_usdc` is a ceiling, not a mode: the buyer still takes free quotes.
Payment preparation starts only when a positive quote wins.

Paid execution runs on the network of the buyer role's mint: mainnet for a buyer
set up with mainnet USDC (the `buyer:init` default), devnet otherwise
(`buyer:init --network devnet`). It needs:

- a buyer role whose `rpcUrl` serves that network (checked by its genesis hash)
  and whose wallet holds its USDC, plus a little SOL for the transactions it
  signs itself (withdraw, recover, or a close the seller does not settle). On
  devnet, get them from the [Solana devnet faucet](https://faucet.solana.com)
  and [Circle's devnet faucet](https://faucet.circle.com); on mainnet they are
  real funds. Each payment channel opens with 1 USDC. For safety, 1 USDC is also
  the maximum for now; the buyer can lower it to 0.01 USDC. Choosing a higher
  amount is planned. No Gyblos command funds a role;
- `request.selection.model_id` matching an eligible seller offer, reasoning
  `off`, `request.network` the role's network and `request.asset` the role's
  mint, with `request.max_usdc` the maximum charge for one response and
  `request.price_ceilings` the highest prices it accepts (protocol fee
  included). A seller you pick in the desktop app is paid at its listed rates or
  lower for that request instead (a live quote of zero for both input and output
  is answered free), and `request.max_usdc` still caps the charge. A seller
  whose input or output rate rises above the listed rates is refused before
  anything is sent.

In the CLI endpoint, models the buyer can recount use recounted quotes and need
their pinned public tokenizer. `pnpm buyer:setup` prepares the shared Qwen3
profile; prepare another pinned profile before first use, for example with
`gyblos tokenizer --model qwen3.6-35b-a3b`,
`gyblos tokenizer --model qwen4-35b-a3b` or
`gyblos tokenizer --model deepseek-v4.1-flash-1214`. Other models can use
provider-declared usage without the tokenizer (see
[Payment sessions](payment-sessions.md#prerequisites)).

A paid request above 128 output tokens or 64 KiB of input needs an updated
seller, and runs for at most 20 minutes; a seller can turn these off with
`[limits] long_requests = false`. See
[long requests](payment-sessions.md#long-requests).

If a channel needs recovery, stop the buyer and follow the
[channel recovery guide](recovery.md#reusable-batch-recovery). Never reset or
delete a journal or lock to bypass the block.

#### Endpoint token

The endpoint listens on loopback only and refuses browser requests, but loopback
is not authentication. Both buyer modes require authentication, even for free
requests. Starting either mode for the first time creates `api-token` in the
buyer home, a private 0600 file, and later starts reuse it. Send it as
`Authorization: Bearer <token>` or, as Anthropic SDKs do, `x-api-key: <token>`.
A request without it gets 401 `PAID_BUYER_UNAUTHORIZED` with
`x-should-retry: false`, before its body is read. The token is never printed;
read it yourself:

```sh
export OPENAI_API_KEY="$(cat .local/gyblos/buyer/api-token)"
curl http://127.0.0.1:4031/v1/chat/completions \
  -H "Authorization: Bearer $OPENAI_API_KEY" \
  -H 'content-type: application/json' \
  -d '{"model":"qwen3-0.6b","messages":[{"role":"user","content":"Hello"}]}'
```

With an OpenAI SDK, set `baseURL` (`base_url` in Python) to
`http://127.0.0.1:4031/v1` and `apiKey` to the token.

`gyblos buyer agent` sends the token to port 4031 only after the program there
proves that it knows it ([ADR 0084](adr/0084-buyer-proves-the-token-first.md)).
Start your own tools while the buyer is running.

> **Warning:** Anyone who can read `api-token`, or run as your user, can spend
> up to `request.max_usdc` of the buyer wallet's USDC per request, and an
> on-chain payment cannot be undone. Run the paid buyer only on a machine you
> control, with a wallet that holds only what you mean to spend. To rotate the
> token, stop the buyer, delete `api-token` and start it again. The same token
> authorizes both modes, so protect it even when using only free quotes.

Startup reasons beyond the free ones: `BUYER_PAYMENT_NETWORK_MISMATCH` (RPC,
network or asset not the role's network and mint),
`BUYER_PAID_MODEL_UNSUPPORTED` (a mismatch between the quote's metering mode and
whether the model has a pinned tokenizer; declared quotes buy any model without
one; this is the last check before payment, because the selection already drops
such a quote as that seller's failure, `CONTROL_POLICY_MISMATCH`, and asks
another seller), `BUYER_PAID_MODELS_UNSUPPORTED` (the explicit paid entry
`startPaidBuyer` serves only `request.selection`; the automatic buyer serves the
`models` list), `BUYER_WALLET_KEY_INVALID`, `BUYER_TOKENIZER_UNAVAILABLE`,
`BUYER_PAYMENT_JOURNAL_UNAVAILABLE` (another buyer is running with this home, or
the lock an earlier one left there cannot be taken; the message says which) and
`PRIVATE_FILE_UNAVAILABLE` (the payment records cannot be read; never delete
them).

## Control queries

The seller exposes `catalog.get`, `presence.get` and `offer.request` on the
`gyblos/control/1` protocol, separate from execution. A query never runs
inference, takes a payment or reserves capacity, and never triggers a warmup.
The catalog lists every ready offer; a request for an unsupported reasoning
level or a busy offer is refused. A background lifecycle renews availability
through private warmups and memory checks. While the previous check is still
valid, a running check changes nothing: the seller goes on giving prices and
answering, and a question cancels the check. With no valid check left, a running
check reports `BUSY`. A check that fails or reaches its deadline expires the
offer at once, and only a new successful check restores it. The seller discards
late results and waits for the engine to finish before starting another check.
Until the engine finishes a cancelled check, the offer is unavailable unless it
is answering the question that cancelled it. While every place is taken by
answers, the text they produce renews the offer instead of a check. If the
engine never finishes it, the offer stays out of selection indefinitely.

An aborted generation keeps its place until the engine finishes it. Meanwhile
the offer is out of the catalog and answers `BUSY`, and the seller starts
neither a new generation nor a warmup on it. A late result is discarded. Once
the engine finishes, a caller cancellation preserves the remaining lifetime of
the previous observation. A seller deadline requires a new successful check. An
engine that never finishes keeps the offer out of selection indefinitely. See
[discovery.md](discovery.md#model-readiness) for timing and cancellation limits.

The programmatic `@gyblos/buyer/control` client connects to one chosen seller
with a caller-owned peer endpoint and independently confirmed owner, NodeId and
relay policy. `getCatalog`, `getPresence` and `requestOffer` verify request
correlation, signatures and exact quote terms. It does not choose a seller. Call
`close()` when finished; the endpoint stays owned by the caller. There is no
control CLI.

A seller that requests proof of a buyer session receives a short-lived
credential bound to the buyer's node identity. The buyer waits for a matching
control challenge before presenting it. The seller verifies it locally. Keep the
credential private. The signed quote records only that access was verified and
expires no later than the proof.

Quotes indicate observed availability, not guaranteed admission. A record or
quote issued up to 5 s ahead of the buyer's clock is accepted; expiry has no
grace. Keep automatic time sync (NTP) on. Queries have a 10-second absolute
deadline. See [the protocol specification](../packages/protocol/SPEC.md).

### Seller enforcement

When enforcement is active, quotes without verified buyer access cannot start
free or paid inference or open a channel. Existing channels can still be
inspected, reconciled and closed. Buyers using an older client must update it to
obtain a new quote.

This release requires buyer authentication on both sides. Distribute the
compatible buyer first and sign in with `gyblos buyer login` before inference.
Keep seller enforcement enabled during key rotation. An enforcing build with an
empty trust store refuses every new quote. There is no environment switch to
bypass verification.

## Relays

The following settings apply to Iroh. [HTTPS-only peers](transports.md) do not
require relays.

- Default relays: `https://na1.relay.gyblos.com/` and
  `https://na2.relay.gyblos.tech/`, with QUIC address discovery on UDP 7842.
  Each endpoint keeps the lowest-latency relay as its home relay and moves to
  the other when it stops answering. An older buyer that knows only na1 rejects
  a seller whose home relay is na2. Public n0 relays are not used as a fallback.
- The Gyblos relays admit every client, bounded by per-client rate limits.
  Neither role needs a relay token.
- `GYBLOS_RELAY_TOKEN` is optional, only for a relay that requires one
  (`relays.relay_token_env` names a different variable). When set, it must be 32
  to 512 printable characters without spaces, or endpoint binding stops. It is
  sent only to the owned hosts `na1.relay.gyblos.com` and
  `na2.relay.gyblos.tech`. Never put it in a relay URL, an offer, a config file
  or a committed env file, and never print it.
- `GYBLOS_RELAYS` overrides the relay list (comma-separated HTTPS origins), for
  example `https://na1.relay.gyblos.com/,https://na2.relay.gyblos.tech/`. Both
  roles must use the same list. The buyer accepts an offer's relay only if it is
  in that list.
- Iroh prefers a direct path and falls back to the relay. That never retries a
  paid request.

## Relay-only and privacy

A direct connection can expose each peer's IP address to the other. Requiring
relay-only on the seller excludes HTTPS and dual mode. Requiring it on the buyer
restricts `auto` to Iroh relays and conflicts with
`GYBLOS_BUYER_TRANSPORT=https`.

- `GYBLOS_RELAY_ONLY=1` (seller): binds loopback only, advertises no direct
  addresses and rejects an observed non-loopback direct path.
- `GYBLOS_BUYER_RELAY_ONLY=1` (buyer): binds loopback only, ignores
  `GYBLOS_IROH_BIND` and the seller's direct addresses, and dials only the
  offer's configured relay. An offer without a relay is rejected.
- `GYBLOS_IROH_BIND` sets the UDP bind address; `GYBLOS_IROH_EXTERNAL_ADDR` adds
  a public address to advertise (rejected in relay-only mode).

The relay still sees both peers' IP addresses. Off-host relay-only privacy has
not been measured.

You can test a relay-only seller with its buyer on the same machine. After the
first exchange Iroh may switch to a direct loopback path. Relay-only accepts a
direct path only when its remote address is loopback (`127.0.0.0/8`, `::1` or
`::ffff:127.x.y.z`); a relay-only endpoint binds only loopback, so that path
reveals no address. A local UDP forwarder on loopback (a tunnel or proxy) would
also look like loopback, so do not run one on a relay-only machine.

## Free v2 seller execution

A free offer in `config.toml` starts the control protocol plus the
`gyblos/free/4` (complete response) and `gyblos/free-stream/4` (streaming)
execution protocols. Paid offers use reusable payment channels described in the
protocol specification. Free execution serves a conversation (an optional system
message, then alternating user and assistant turns that start and end with the
user) with reasoning `off`, up to the offer's answer limit
(`free.max_output_tokens`, 4096 by default, at most 32768) within the model's
context. The engine's deadline has two parts: time to read the prompt, 10 ms per
counted input token (a 7000-token agent prompt gets 70 seconds more), and time
to answer, which grows with the requested answer. Together they stay under 170
seconds. In a paid request with tools, an engine that already started its answer
may stay silent for longer, 25 ms per requested token, because some engines send
a tool call only once it is complete.

Set `free.promo_required = true` on a free offer to serve it only to buyers
presenting a valid promo code: a `gyblos-promo-v1` token signed with your owner
key (see `packages/protocol/SPEC.md`), carrying an expiry and a discount in
basis points (10,000 = 100% free). You mint a batch with
`gyblos seller promo mint <count> <discountBps> <days>` and read back what you
issued, with how many codes a buyer already redeemed, with
`gyblos seller promo list`; [Promo codes](promo-codes.md) is the full runbook.
The buyer saves the code with `gyblos buyer code <code>` (the desktop app writes
the same setting) and sends it with every quote request; each code binds to the
first buyer node that redeems it, recorded in `promo-redemptions.json` in the
seller home. A partial discount re-prices a paid offer inside the signed quote,
so payment channels charge the discounted rates.

Each offer learns how fast its engine reads a prompt, in input tokens per
second, only from the engine's own timing of the input in each completed answer.
Tokens that the engine reports as read from its cache are left out. An answer
with fewer than 256 tokens really read, or from an engine that does not time the
input, does not count. A timeout teaches it nothing, since its time also holds
queueing, model loading and hidden reasoning. Buyers send every seller they ask
a rough estimate of each request's size in the quote request, rounded up to a
multiple of 1024 tokens, and an offer that would not finish reading it with 15
seconds left before its deadline refuses the quote with
`CONTROL_TOO_SLOW_TO_READ`; the buyer picks another seller before any prompt is
sent. The seller that answered the conversation's previous turn less than 4
minutes ago is not sent the size, since its prompt cache likely still holds most
of it. A seller from before this field refuses the sized quote as invalid; the
buyer asks it once more without the size and does not count the refusal against
it. The estimate lives in memory: after a restart the offer accepts every size
until it measures again.

### Token caps

`daily_token_cap` applies across all buyers and `per_buyer_cap` per
authenticated NodeId, both counting input plus output tokens
([configuration.md](configuration.md#file-reference-version-1)). The seller
reserves input plus maximum output before inference; only a valid recounted
completion that was not cut by length returns unused tokens, and a cut answer,
errors or cancellation keep the reservation. Caps live in memory and reset on
restart; renewing availability does not reset them. The per-buyer cap is best
effort: a new NodeId gets its own allocation, but not more of the shared offer
cap.

Token caps and readiness belong to each free offer. A busy model can coexist
with an available sibling while the seller has room. Set
`max_concurrent_requests` inside each `[[offers]]` for a model cap and in
`[limits]` for the shared cap. See
[seller limits](configuration.md#seller-limits) and
[per-model welcome credits](free-credits.md#seller-execution). Across the
seller, quotes are single-use through expiry and `max_free_buyers_per_day`
counts buyers across all offers. A quote for an offer the catalog no longer
lists is refused with `CONTROL_MODEL_UNSUPPORTED`; a selection no offer serves
gets `FREE_EXECUTION_UNSUPPORTED`. Startup rejects quotes issued at or before
its startup time, so the seller needs a trustworthy wall clock across restarts.
Disconnecting or retrying never refunds uncertain work or reuses a consumed
quote. No fallback happens after any prompt bytes were sent, and nothing on this
channel authorizes payment.

### Metering modes

Every quote carries the offer's metering mode:

- **Recounted**: the model's public tokenizer is pinned (the catalog's Qwen3
  hybrid models, `qwen3.6-35b-a3b`, `qwen4-35b-a3b` and
  `deepseek-v4.1-flash-1214`). The seller counts the prompt and output with it,
  as the buyer can.
- **Declared**: any other model, served through the `openai` or `anthropic`
  engine. The usage is the provider's, which the buyer cannot check. The seller
  therefore:
  - reserves each message's UTF-8 bytes plus 64 tokens per message for the chat
    template, and never refunds that reservation;
  - stops a stream with `FREE_EXECUTION_LIMIT_EXCEEDED` once it would deliver
    more than 32 bytes per allowed output token;
  - treats a count below one input token, below one output token per 32
    delivered bytes, above `maxTokens` or beyond the model's context as an
    invalid provider response (`SELLER_CANNOT_CONTINUE`, reason
    `engine_invalid_response`);
  - reports a stopped stream's delivered bytes, at most `maxTokens`.

An engine on this machine renews readiness with a one-token private warmup and
memory checks. An engine the seller pays per call renews by describing its model
only and never generates for readiness.

### Free-service availability limits

The seller serves at most `max_free_buyers_per_day` distinct NodeIds per UTC day
(default 1,024, at most 65,536; see
[Seller limits](configuration.md#seller-limits)). A peer with many cheap NodeIds
can fill that table while using little of the daily token budget; new buyers
then get `FREE_EXECUTION_BUSY` until the next UTC day or a restart. Buyers
already tracked keep their own limits. The bound protects memory; it does not
guarantee fair access.

After admission, cancellation keeps the full input-plus-output reservation, even
when no answer arrived, so repeated cancellations across cheap NodeIds can
exhaust the shared daily budget.

Buyer cancellation or a failed response write during generation leaves cached
engine readiness intact. A seller that leaves discovery while it answers signs
its catalog and publishes it again as soon as the answer ends, unless that would
exceed the index quota or an earlier publication failed; then a later check
publishes it. An engine failure or a seller deadline invalidates readiness. The
seller rechecks as soon as the engine is idle, and quotes stay closed until a
check succeeds. Two failures can come from one request and not from the engine:
the engine refuses the request (HTTP 400, 413 or 422), or its answer is not
valid, for example a tool call that the model wrote wrong. These keep the offer
open; the seller checks the engine within about 10 seconds and closes quotes
only when that check fails. An engine that is really broken can therefore stay
listed for about 10 seconds more.

Free quotes keep the shared quote shape: `authorizer` and `feePayer` hold the
owner's address as placeholders, and both prices and `maxAtomic` are zero. These
fields grant no payment authority, and no payment signer is loaded for them.

## Private free-inference receipts

After a verified free answer, the buyer asks the seller for its signed receipt
on `gyblos/receipt/1`, checks it against its own execution, countersigns it and
stores the pair. This is best effort: a failure never repeats the prompt or
turns a successful answer into a failure. Each role keeps its receipts in
`<home>/<role>/receipts/receipts-v1.json` (directories 0700, files 0600). They
hold signed metadata, not prompts, responses or keys.

Release builds (`GYBLOS_VERSION` set) upload receipts to the metrics collector
of the seller's network: `https://collector-mainnet.gyblos.com/v1` on mainnet,
`https://collector.gyblos.com/v1` on devnet. There is no opt-out for receipts.
They also send telemetry observations unless `GYBLOS_OBSERVATIONS=off`. A build
without `GYBLOS_VERSION`, such as a checkout, uploads only when
`GYBLOS_COLLECTOR_URL` is set. Receipts include the seller's owner address, and
the collector sees the uploader's IP address. Construction, storage bounds and
the upload cursor are in [receipts.md](receipts.md); the collector is described
in [metrics-collector.md](metrics-collector.md).

## Other settings

Operator environment variables and their `config.toml` equivalents are listed in
the
[configuration reference](https://docs.gyblos.com/en/reference/configuration#environment-overrides)
and [configuration.md](configuration.md); variables take precedence over the
file. Check a file with `pnpm gyblos config validate`. Variables used by this
page but not listed there:

| Variable                  | Meaning                                                                     |
| ------------------------- | --------------------------------------------------------------------------- |
| `GYBLOS_LAB_HOME`         | Lab state home (default `.local/lab`).                                      |
| `GYBLOS_VERSION`          | Set by release builds; turns on receipt upload and the update check.        |
| `GYBLOS_UPDATE_CHECK`     | `0` turns off the update check of the seller and buyer commands and daemon. |
| `GYBLOS_COLLECTOR_URL`    | Collector base URL; https, or http on loopback only.                        |
| `GYBLOS_OBSERVATIONS`     | `off` stops uploading telemetry observations.                               |
| `GYBLOS_BUYER_TRANSPORT`  | [Peer transport](transports.md), `auto` (default), `iroh` or `https`.       |
| `GYBLOS_BUYER_RELAY_ONLY` | Buyer relay-only mode ([Relay-only and privacy](#relay-only-and-privacy)).  |

Ports: the buyer endpoint listens on `127.0.0.1:4031`; the seller reaches its
Ollama at the offer URL on loopback. The lab uses its own ports; see
[lab/README.md](../lab/README.md#lab-ports).

`role.json` and `config.toml` are validated before use: required fields, Solana
addresses, lowercase hex NodeIds, HTTP(S) RPC URLs and canonical positive
decimal-string amounts (`"10"`, not `"0010"`). They reject unknown fields.
Validation errors never echo field values, so an RPC URL with provider
credentials is never printed.
