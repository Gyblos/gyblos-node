# Guided buyer setup

`pnpm buyer:init` prepares a local buyer from a checkout: it creates the buyer
identity and writes its `config.toml`. It makes no discovery or RPC request,
starts no engine, downloads nothing and sends no payment transaction.

Prerequisites: a checkout with dependencies installed
(`pnpm install --frozen-lockfile`) and an interactive terminal.
`pnpm buyer:init --help` works without one.

```sh
pnpm buyer:init
pnpm gyblos buyer login
pnpm buyer:chat
```

Before it saves anything, setup prints a summary similar to the following:

```text
Model: qwen3-0.6b; reasoning: off.
Variant: [none]; Quantization: Q4_K_M.
Maximum output tokens: 4096.
Maximum spend per answer: 0 USDC (free answers only).
If you pay for answers, each payment channel holds up to 1 USDC of yours and can be used for up to 23 hours 50 minutes; what you do not spend comes back when it is settled.
Seller: any registered seller, free answers only.
The buyer checks the identity of every seller in the public registry before using it.
```

Answer `y` or `yes` to save. Setup then lists what is still missing to pay for
answers: USDC in the buyer wallet, for a Qwen3 model the tokenizer that
`gyblos buyer setup` downloads, a maximum per answer above zero and price
limits. `gyblos buyer max` sets the maximum. `gyblos buyer auto` sets the price
limits of a buyer that uses any seller; for a named seller, edit
`request.price_ceilings` in `config.toml`. The last line names the next
commands: sign in with `gyblos buyer login`, which chat requires, then start it.

A buyer can add `cached_input_usdc_per_mtok` to `request.price_ceilings` in the
configuration. Use a decimal string from zero through the normal input limit.
Without this field, the ordinary input ceiling also covers cache reads. A quote
without a separate rate uses its normal input rate for this check. The public
seller listing contains only ordinary input and output rates.

No buyer setting is needed to see a cache count. On a completed turn,
`gyblos buyer chat --json` can return `data.usage.cachedInputTokens` even on a
free offer or an offer without a separate rate. Zero is a reported value. An
absent field means the count is unknown. See
[endpoint behavior](running-a-node.md#endpoint-behavior) for the API formats.

`pnpm buyer:chat` opens a terminal chat; see [Buyer](running-a-node.md#buyer)
for the chat commands and the local buyer endpoints.

## Short and advanced setup

The default form asks only for a seller's NodeId and, when you give one, that
seller's owner wallet. `pnpm buyer:init --advanced` asks for every field:

| Field                                                     | Short setup                  | Default                         |
| --------------------------------------------------------- | ---------------------------- | ------------------------------- |
| Seller NodeId (Enter for any registered seller)           | asked                        | none: any seller in the index   |
| Seller owner wallet                                       | asked when a NodeId is given | none                            |
| Model ID                                                  | uses the default             | `qwen3-0.6b`                    |
| Variant                                                   | uses the default             | none                            |
| Quantization                                              | uses the default             | `Q4_K_M`; none for other models |
| Maximum output tokens (1 to 32768)                        | uses the default             | `4096`                          |
| Maximum spend per answer in USDC (up to the deposit)      | uses the default             | `0`                             |
| Maximum input and output price in USDC per million tokens | uses the default             | `0` and `0`                     |
| Discovery index URL                                       | uses the default             | the network's Gyblos index      |
| Seller relay URL                                          | uses the default             | `https://na1.relay.gyblos.com/` |
| 8004 registry RPC URL                                     | uses the default             | the network's public RPC        |

Guided setup and desktop setup both save a payment session with a lifetime of 23
hours 50 minutes. Each payment channel opens with 1 USDC. For safety, 1 USDC is
also the maximum for now; the buyer can lower it to 0.01 USDC. Choosing a higher
amount is planned. The initial request ceiling is zero, and setup refuses a
ceiling above the 1 USDC channel deposit, since one answer cannot cost more than
its channel holds. Existing paid profiles must add the session settings before
starting. See
[updating an existing payment profile](payment-sessions.md#explicit-startup-policy).

With no seller, setup saves an open-network buyer: no configured sellers and
`"discovery": { "open": true }`. It then uses any seller the index lists whose
8004 agent registry entry matches. Short setup accepts free offers. Advanced
open setup with a positive request maximum and paid rates enables paid Auto (see
[discovery.md](discovery.md#open-discovery)). Short setup does not discover a
model or check a seller's availability.

To name one seller, get its public NodeId and owner wallet from an independent,
trusted source; the seller prints both with `gyblos doctor`. A discovery listing
is not identity proof. `gyblos buyer sellers` lists the NodeIds of the sellers
the discovery index currently lists, but only as a convenience; it does not
prove identity.

## Network

Setup prepares a buyer that pays on Solana mainnet by default.
`pnpm buyer:init --network devnet` prepares a test buyer that pays on devnet.
The network sets the request's network and asset (mainnet USDC on mainnet), the
8004 registry the buyer checks sellers in, the default discovery index
(`https://discovery.gyblos.com/v1` on devnet,
`https://discovery-mainnet.gyblos.com/v1` on mainnet) and the default RPC:
`https://api.devnet.solana.com` on devnet and
`https://api.mainnet-beta.solana.com` on mainnet.

A buyer home stays on one network, because its role's mint binds it: mainnet
USDC means mainnet, any other mint means devnet. Setup refuses a role of the
other network (`BUYER_INIT_UNAVAILABLE`). Use a separate `GYBLOS_HOME` for each
network. Before it saves, the terminal setup also reads the genesis hash from
the role's RPC (`rpcUrl` in `role.json`, taken from `GYBLOS_RPC_URL` when the
role is created) and refuses an RPC that does not answer or serves another
network (`BUYER_INIT_NETWORK_MISMATCH`).

On mainnet, paid answers spend real USDC from the buyer wallet. The seller pays
the Solana fees to open and settle each payment channel; the wallet needs SOL
only to withdraw a deposit, recover a channel, or close one the seller does not
settle (see [SOL and network fees](payments.md#sol-and-network-fees)). Each
payment channel opens with 1 USDC. For safety, 1 USDC is also the maximum for
now; the buyer can lower it to 0.01 USDC. Choosing a higher amount is planned.
Setup prints the 1 USDC channel maximum before the first question.

## Answering the questions

- Press Enter to accept the value in brackets. An empty optional field shows as
  `[none]`. A field with a default that can be empty also shows `- to clear`.
- Each answer is checked at once. An invalid answer names the field and gives a
  hint; only that question repeats.
- Custom model names are kept exactly. A name that starts with punctuation or
  contains whitespace asks for confirmation; the buyer checks availability when
  it requests a quote.
- Enter amounts in USDC with up to six decimals (micro-USDC). Price ceilings are
  USDC per million tokens. The file stores exact atomic amounts.

## Spending ceiling

The default spending ceiling and both price ceilings are zero, so the buyer
accepts free quotes only, and `buyer:chat` shows the mode
`automatic (free quotes only)`.

The ceiling applies per request and includes the protocol fee. A positive
ceiling does not force payment: the buyer still chooses free or paid execution
from each verified signed quote. Paid execution needs USDC of the buyer's
network in the buyer wallet; the seller pays the channel fees. In the CLI, only
recounted quotes need the pinned tokenizer. `pnpm buyer:init` neither funds the
wallet nor downloads the tokenizer; run `pnpm buyer:setup` to prepare the shared
Qwen3 tokenizer for the CLI. For a non-default pinned metering profile, run
`pnpm gyblos tokenizer --model <model>`. Before sending any paid chat through
the buyer it manages, the desktop app waits for that buyer to verify its local
tokenizer, downloading the pinned artifacts automatically if the copy is
missing. A copy that fails verification stops paid use. See
[Paid endpoint](running-a-node.md#paid-v2-buyer-endpoint).

Stopping a paid desktop chat during tokenizer preparation leaves its budget
available. The app checks readiness with an authenticated, empty request to the
local buyer before it reserves the response budget. If the chat request has
already been sent, the buyer keeps the reservation until the payment outcome is
known.

## Endpoints and relays

The discovery index provides availability only. The generated settings always
enable independent 8004 verification against the configured RPC and never set a
manual-trust override. At runtime the buyer needs both the index and that RPC;
nothing skips discovery or identity checks when they are unavailable.

URLs with a username, password, query or fragment, and remote plain HTTP, are
refused; loopback HTTP is allowed for local services. Keep provider credentials
out of shared configuration and terminal recordings.

The relay must already be allowed by `GYBLOS_RELAYS` (default: the Gyblos
relay). Choosing another relay in the form does not add it to that list, so set
`GYBLOS_RELAYS` before setup and use the same value for chat. The Gyblos relays
admit every client, so chat needs no relay token. `GYBLOS_RELAY_TOKEN` is only
for a relay that requires one: set it privately in the buyer's environment, and
never put it in `config.toml`, a shared command or a recording. Setup does not
ask for, print or save it. See [Relays](running-a-node.md#relays).

The 8004 RPC you enter does not change the payment RPC. Paid execution uses the
`rpcUrl` in the buyer's `role.json`, which role setup takes from
`GYBLOS_RPC_URL` when it first creates the role. Without it, the role uses the
public RPC of its network (see [Network](#network)).

## Local files

Setup saves `config.toml` in the buyer home: `.local/gyblos/buyer/` from a
checkout, or `$GYBLOS_HOME/buyer/` when `GYBLOS_HOME` is set. It creates or
reuses the buyer identity with the USDC mint of its network; existing
identities, journals and other state are kept. The
[`config.toml` reference](running-a-node.md#optional-buyer-config-toml-and-discovery)
lists every key. If an older `selection.json` is present instead, the buyer
converts it once at startup and renames it to `selection.json.migrated`.

The buyer directory is private (0700) and the settings file is private (0600).
Setup never overwrites settings: it refuses an existing `config.toml` (or a
legacy `selection.json`), including a symlink, before the first question and
again when it saves. There is no force option. To reconfigure, edit the existing
file and keep its private mode. Rewrites by `gyblos buyer` subcommands or the
desktop app replace the whole file, so hand-added comments are not preserved.

Cancelling before confirmation changes nothing. If setup is interrupted after
confirmation, new identity files may remain; a rerun reuses them. Inspect the
result before you rerun. Setup does not create a backup or recovery phrase, and
it never resets payment uncertainty or discovery replay history.

## Errors

The terminal prints a sentence. With `--json`, `detail.code` holds the code:

- `BUYER_INIT_INVALID`: an invalid form value, an unsupported bound or an unsafe
  URL. The message names the field, never its value, and the terminal repeats
  the question.
- `BUYER_INIT_EXISTS`: settings already exist and are preserved. Edit the buyer
  `config.toml` to reconfigure.
- `BUYER_INIT_UNAVAILABLE`: unsafe local paths, another setup running, state
  that cannot be read, cancellation during setup, or an existing role with
  another mint. A different mint needs a separate `GYBLOS_HOME`.
- `BUYER_INIT_NETWORK_CHANGE`: the home's `role.json` uses another network's
  USDC mint. Nothing is saved. Run with `--network` set to the network the home
  already uses (for a devnet home, `--network devnet`), or use a separate
  `GYBLOS_HOME`. Without `--network` the default is mainnet, so the home is not
  changed silently.
- `BUYER_INIT_NETWORK_MISMATCH`: the role's RPC did not answer or serves another
  network than `--network`. Nothing is saved; point `rpcUrl` in `role.json` at
  an RPC of that network, or use a separate `GYBLOS_HOME`.

After setup, `gyblos buyer doctor` checks the home, its settings and whether the
GitHub sign-in can still be renewed, with no network call from the checks;
`gyblos buyer doctor --online` also checks the RPC network, the wallet's USDC
and SOL and the discovery index. It never pays, changes no buyer file (a home
still on the old `selection.json` is reported, not migrated), never prints the
RPC address, and exits 1 when a check fails.

A separate `GYBLOS_HOME` creates a separate buyer identity. It does not move
balances, payment history or replay state, so keep the old home for any pending
recovery, reconciliation or withdrawal ([recovery.md](recovery.md)). Never
delete keys or clear journals to make setup succeed.

## For contributors

The CLI is a thin host over `@gyblos/node/buyer-init`, which holds the form
defaults, validation, plan builder and private initializer, so other hosts such
as the desktop app reuse the same rules. Runtime selection, quote verification
and execution stay in the buyer.
