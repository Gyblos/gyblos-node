# Node configuration file (`config.toml`)

This page is the complete reference for `config.toml`: every section, key,
default, environment override and issue code, as
`packages/node/src/node-config*.ts` parses them. The public
[configuration reference](https://docs.gyblos.com/en/reference/configuration) is
the operator subset for the Docker seller; start there if you run a seller.

The seller node reads the file at startup ([Seller startup](#seller-startup)).
`gyblos seller init` writes a starting file with one free offer
([Seller](running-a-node.md#seller)), `gyblos config validate` checks a file,
and `gyblos doctor` checks a whole seller before it starts
([Seller preflight](#seller-preflight-gyblos-doctor)).

## Smallest valid file

`version` and `[node].network` are the only required keys. A seller also needs
at least one `[[offers]]` entry:

```toml
version = 1

[node]
network = "devnet"

[[offers]]
model = "qwen3-0.6b"
engine = { kind = "ollama", url = "http://127.0.0.1:11434/" }
reasoning = ["off"]
free = { daily_token_cap = 200000, per_buyer_cap = 20000 }
```

[examples/seller-daemon.toml](../examples/seller-daemon.toml) is the commented
version of this file.

## Which file is read

| Reader                                       | File                                                                                                                                  |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `gyblos seller start` (`pnpm node:start`)    | `GYBLOS_CONFIG` if set (it must exist), else `./config.toml` if present; the packaged release reads `config.toml` in its home instead |
| `gyblos doctor`, `gyblos seller init`        | The same file as `gyblos seller start`                                                                                                |
| `gyblos config validate`                     | `--config PATH`, else `./config.toml`; it ignores `GYBLOS_CONFIG`                                                                     |
| Local buyer (`[telemetry]`, `[diagnostics]`) | The same file as `gyblos seller start`; the buyer's role and its own `config.toml` own everything else                                |

Relative paths resolve against the working directory, which is the repository
root under `pnpm node:start`. The rule lives in `nodeConfigPath`
(`@gyblos/node/node-config-file`).

## Validate a file

```sh
pnpm gyblos config validate --config path/to/config.toml
```

On success the first line is `PATH: OK (version 1)`. It then prints every
effective setting with its source (`default`, `file node.network`,
`env GYBLOS_HOME`), the offers, and each secret variable by name with `set` or
`not set`.

On failure it prints `PATH: INVALID (N issue(s))` and one line per problem: an
issue code and a key path, such as
`NON_CANONICAL_DECIMAL  offers[1].price.input_per_mtok`. Warnings go to standard
error as `warning` followed by a code and a key path, for example
`warning  REASONING_UNVERIFIED  offers[0].reasoning`; they never fail the file.
The exit code is `0` for a valid configuration and `1` otherwise, including
usage errors.

The command also checks the current `GYBLOS_*` environment, because those
variables override the file. An invalid environment prints
`PATH: file OK, environment INVALID`.

What it never prints:

- A value that came from the environment; only the variable's name.
- The value that failed; only its code and key path.
- A full URL. `rpc_url`, relays, `discovery.url` and engine `url` appear as
  their origin (`scheme://host[:port]`), followed by `<path hidden>` when the
  URL has a path, because providers such as Alchemy and QuickNode put the API
  key in the path.
- TOML source text. A syntax error reports a line and column only.

`config validate` does not check the seller-only refusals
([Startup codes](#startup-codes)), does not print `[limits]` or `[diagnostics]`,
and checks `GYBLOS_RPC_URL`, which the seller ignores. Use `gyblos doctor` for
the seller's view.

## Precedence and environment

For each setting, the first source that sets it wins:

1. `GYBLOS_*` environment variables.
2. `config.toml`.
3. Built-in defaults.

The resolver (`resolveNodeConfig`) also accepts programmatic flags above the
environment (`NODE_CONFIG_FLAGS`), but no `gyblos` command exposes them.

| Setting               | Environment                 | File key                  | Default                                                              |
| --------------------- | --------------------------- | ------------------------- | -------------------------------------------------------------------- |
| network               |                             | `node.network`            | `devnet`                                                             |
| home                  | `GYBLOS_HOME`               | `node.data_dir`           | `.local/gyblos`                                                      |
| RPC URL               | `GYBLOS_RPC_URL`            | `node.rpc_url`            | the network's public RPC; `https`, or `http` on loopback             |
| payout wallet         |                             | `node.payout_wallet`      | unset                                                                |
| relays                | `GYBLOS_RELAYS`             | `relays.urls`             | `https://na1.relay.gyblos.com/` and `https://na2.relay.gyblos.tech/` |
| relay token variable  |                             | `relays.relay_token_env`  | `GYBLOS_RELAY_TOKEN`                                                 |
| seller transport      |                             | `transport.mode`          | `iroh`                                                               |
| public origin         |                             | `transport.https_origin`  | unset                                                                |
| HTTPS listener        |                             | `transport.https_bind`    | `127.0.0.1:8443` when HTTPS is enabled                               |
| seller relay-only     | `GYBLOS_RELAY_ONLY`         | `transport.relay_only`    | off                                                                  |
| Iroh bind address     | `GYBLOS_IROH_BIND`          | `transport.bind`          | unset                                                                |
| Iroh external address | `GYBLOS_IROH_EXTERNAL_ADDR` | `transport.external_addr` | unset                                                                |
| buyer relay-only      | `GYBLOS_BUYER_RELAY_ONLY`   | `buyer.relay_only`        | off                                                                  |
| discovery publication | `GYBLOS_DISCOVERY_PUBLISH`  | `discovery.publish`       | off                                                                  |
| discovery index URL   | `GYBLOS_DISCOVERY_URL`      | `discovery.url`           | the `node.network` index (below)                                     |
| file telemetry        |                             | `telemetry.file`          | off                                                                  |
| diagnostics           |                             | `[diagnostics]`           | enabled, level `warn`                                                |
| seller limits         |                             | `[limits]`                | see [Seller limits](#seller-limits)                                  |
| offers                |                             | `[[offers]]`              | none                                                                 |

The default discovery index follows `node.network`: devnet uses
`https://discovery.gyblos.com/v1` and mainnet uses
`https://discovery-mainnet.gyblos.com/v1`.

How the environment is read:

- `GYBLOS_HOME`, `GYBLOS_IROH_BIND` and `GYBLOS_IROH_EXTERNAL_ADDR` count only
  when non-empty.
- `GYBLOS_RELAY_ONLY` and `GYBLOS_BUYER_RELAY_ONLY` are on only for `1`. Any
  other value is off; a value other than `1` or `0` (including empty) also adds
  the warning `ENV_SWITCH_NOT_STRICT`, because it still overrides the file.
- `GYBLOS_DISCOVERY_PUBLISH` accepts `1` or `0`; anything else is an error.
- `GYBLOS_DISCOVERY_URL` from the environment is checked only when publication
  is on. A file URL is always checked.
- `GYBLOS_RELAYS` is a comma-separated list of relay origins.
- A relay-only seller with an external address is refused
  (`RELAY_ONLY_CONFLICT`), whichever source set each value.

The packaged release (`GYBLOS_PACKAGED=1`, set by its launcher) keeps its home
in `~/.gyblos` and reads `config.toml` there. The resolver's reported default is
still `.local/gyblos`, so `config validate` shows that default unless
`GYBLOS_HOME` is set. The seller image sets `GYBLOS_CONTAINER=1`, which changes
only how `gyblos seller status` finds the daemon.

## Secrets

Secrets never go in the file. The file names the environment variable that holds
each secret:

```toml
[relays]
relay_token_env = "GYBLOS_RELAY_TOKEN"

[[offers]]
engine = { kind = "openai", url = "https://api.example.com/v1", api_key_env = "UPSTREAM_API_KEY", context_tokens = 131072 }
```

The validator refuses, with `INLINE_SECRET`:

- A key named like a credential (`api_key`, `token`, `secret`, `password`,
  `private_key`, `auth`, `credentials` and similar) that holds a literal value,
  anywhere in the file, including inside unknown tables.
- A `*_env` value that looks like a pasted token rather than a variable name:
  characters a variable name cannot hold, or at least 24 characters with a run
  of 16 or more letters and digits that includes a digit.
- A URL with user info or a credential-named query parameter, and any query on
  `node.rpc_url`. A keyed RPC URL belongs in `GYBLOS_RPC_URL`.

Unknown key names that look like tokens by the same rule are reported as
`<key>`. These checks catch common mistakes but cannot recognize every secret,
such as a token in a URL path. Review a file before you share it.

## File reference (version 1)

Unknown keys are errors (`UNKNOWN_KEY`). Integer settings (`version`, the free
caps, `context_tokens`, `[limits]`) must be TOML integers: a float such as `1.0`
or `1e3` is `WRONG_TYPE`. An integer out of range is `UNSUPPORTED_VERSION`,
`INVALID_CAP`, `INVALID_LIMIT` or `INVALID_VALUE`, however many digits it has.
The file may be at most 64 KiB (`FILE_TOO_LARGE`) and 8 tables deep.

### Top level

| Key       | Type    | Required | Meaning                                          |
| --------- | ------- | -------- | ------------------------------------------------ |
| `version` | integer | yes      | Schema version; only `1` (`UNSUPPORTED_VERSION`) |

### `[node]`

| Key             | Type   | Meaning                                                                                                                                                        |
| --------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `network`       | string | Required. `"devnet"` or `"mainnet"`; see [Network](#network)                                                                                                   |
| `data_dir`      | string | Local home, same meaning as `GYBLOS_HOME`; relative paths resolve against the working directory. The seller refuses it (see [Seller startup](#seller-startup)) |
| `payout_wallet` | string | A Solana address, never the node key. The seller refuses it; the role file owns the payout                                                                     |
| `rpc_url`       | string | `https`, or `http` on loopback; no credentials or query. The seller refuses it; the role file owns the RPC                                                     |

### `[relays]`

| Key               | Type             | Meaning                                                                                                                       |
| ----------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `urls`            | array of strings | 1 to 8 HTTPS origins without path, query or credentials; duplicates after normalization are refused (`DUPLICATE_VALUE`)       |
| `relay_token_env` | string           | Name of the variable that holds a relay token. The Gyblos relays need no token; set it only for an owned relay that needs one |

### `[transport]`

| Key             | Type    | Meaning                                                                                                     |
| --------------- | ------- | ----------------------------------------------------------------------------------------------------------- |
| `mode`          | string  | `iroh` (default), `https` or `both`                                                                         |
| `https_origin`  | string  | Required in `https` and `both`. Canonical public HTTPS origin with lowercase DNS name and implicit port 443 |
| `https_bind`    | string  | Optional HTTPS listener, default `127.0.0.1:8443`. Literal IPv4 or bracketed IPv6, port 1 to 65535          |
| `relay_only`    | boolean | Restricts the seller to Iroh relays. Incompatible with either HTTPS mode                                    |
| `bind`          | string  | Local Iroh socket address, `ip:port` (IPv6 in brackets); port may be 0                                      |
| `external_addr` | string  | Advertised socket address, `ip:port`; port 1 or above                                                       |

Omit both HTTPS fields for Iroh. HTTPS-only sellers cannot use the Iroh `bind`,
`external_addr` or `relay_only` fields or their environment overrides. Omit the
relay-only option entirely, even for `false` or `0`. A seller with
`relay_only = true` or `GYBLOS_RELAY_ONLY=1` cannot enable HTTPS. Do not use a
path, a trailing slash, a port, a query, a fragment, an IP literal or
credentials in the origin. See [peer transports](transports.md) for TLS files,
pass-through and privacy. The origin is public on opt-in discovery. The engine
URL stays in the offer.

### `[buyer]`

| Key          | Type    | Meaning                                                 |
| ------------ | ------- | ------------------------------------------------------- |
| `relay_only` | boolean | The local buyer connects to sellers only through relays |

Set `GYBLOS_BUYER_TRANSPORT` to `auto` (default), `iroh` or `https`. Relay-only
restricts automatic selection to Iroh relays and conflicts with HTTPS-only
selection. See [buyer routing](transports.md#buyer-routing-and-discovery) for
the `[[sellers]]` fields `https_origin` and `iroh_available`.

The buyer stores its price ceilings, including the optional
`cached_input_usdc_per_mtok`, under `[request.price_ceilings]` in its
[own config.toml](running-a-node.md#optional-buyer-config-toml-and-discovery).

### `[discovery]`

| Key       | Type    | Meaning                                                  |
| --------- | ------- | -------------------------------------------------------- |
| `publish` | boolean | Publish signed records to the discovery index            |
| `url`     | string  | Discovery index base URL; `https`, or `http` on loopback |

### `[telemetry]`

| Key    | Type    | Meaning                                                                       |
| ------ | ------- | ----------------------------------------------------------------------------- |
| `file` | boolean | Write private local telemetry to the role's file sink. File-only; default off |

The seller and the free local buyer read this key. It has no external
destination, and a programmatically injected sink takes precedence. See
[Telemetry](telemetry.md#file-telemetry-at-startup).

### `[diagnostics]`

| Key       | Type    | Default | Meaning                                                          |
| --------- | ------- | ------- | ---------------------------------------------------------------- |
| `enabled` | boolean | `true`  | Write operational diagnostics under `<home>/<role>/diagnostics/` |
| `level`   | string  | `warn`  | Minimum level: `debug`, `info`, `warn` or `error`                |

The buyer and seller apply these settings from the configuration file. The
seller records failed payment-channel attempts. See
[Operational diagnostics](diagnostics.md#configuration).

### `[limits]`

Seller capacity. See [Seller limits](#seller-limits).

### `[[offers]]`

At most 32 entries. Each model may appear once; aliases count as the same model.

| Key         | Required | Meaning                                                                                                                                                                                                |
| ----------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `model`     | yes      | A catalog id or alias from `packages/protocol/src/models.ts` (for example `gpt-oss-20b`, `qwen3-30b-a3b`, `qwen3:0.6b`), or any identifier with `custom = true`                                        |
| `custom`    | no       | `true` for a model outside the catalog. A catalog model with `custom = true` loads as the catalog model with the warning `CUSTOM_MODEL_NOW_IN_CATALOG`; an unknown model without it is `UNKNOWN_MODEL` |
| `engine`    | yes      | Engine table, below                                                                                                                                                                                    |
| `reasoning` | no       | Non-empty list of distinct levels from `off`, `low`, `medium`, `high`; see [Reasoning levels](#reasoning-levels-per-model)                                                                             |
| `options`   | no       | Request options this offer applies; see [Request options](#request-options)                                                                                                                            |
| `cost`      | no       | Local [costs and margin](#cost) for this model                                                                                                                                                         |
| `price`     | one of   | Paid offer, below                                                                                                                                                                                      |
| `free`      | one of   | Free offer, below                                                                                                                                                                                      |

An offer needs exactly one of `price` and `free` (`PRICING_MISSING`,
`PRICING_CONFLICT`).

Two other optional settings apply to an individual offer.

- `max_concurrent_requests` belongs directly under `[[offers]]`. It caps that
  model at 1–16 simultaneous generations within the
  [seller limits](#seller-limits).
- `[offers.promotions]` enables [welcome credit](#welcome-credit) for a
  designated priced offer. It has no effect on other offers.

#### Request options

`options` lists the request options the engine applies for this offer. The
seller tells a buyer that asks for one of them that the offer serves it, and
sends the value to the engine.

| `engine.kind` | Names it accepts                                                                                      | When `options` is omitted |
| ------------- | ----------------------------------------------------------------------------------------------------- | ------------------------- |
| `ollama`      | `temperature`, `top_p`, `presence_penalty`, `frequency_penalty`, `seed`, `json_object`, `json_schema` | All of them               |
| `openai`      | The same, `json_with_tools` and `parallel_tool_calls`                                                 | None                      |
| `anthropic`   | `temperature`, `top_p`, `json_schema`, `json_with_tools`, `parallel_tool_calls`                       | None                      |

- List only what your provider applies for that model. A provider can reject an
  option, or accept it and ignore it, and this can change from one model to the
  next. Read its documentation; the validator cannot check it.
- List `json_schema` only if your engine really applies the schema, and
  `json_with_tools` only if it does so together with tools. When an answer that
  should be JSON is not, that buyer stops choosing you for JSON for one hour.
- Every offer keeps an answer to one tool call when a buyer asks for that,
  whatever this list says: the seller stops the engine when a second call
  starts, and charges for the first. `parallel_tool_calls` in the list also
  sends the request to the engine (`disable_parallel_tool_use` for Anthropic),
  so your provider does not bill you for calls that are cut. List it only if the
  provider accepts it with tools: some reject the request.
- An empty list turns every other option off. A repeated name is
  `DUPLICATE_VALUE`, and a name that the engine does not accept is
  `INVALID_VALUE`.
- When the engine rejects a request that carries options, the buyer is not
  charged and the offer stays up.
- The native Ollama engine answers with temperature 0 and a fixed seed. A
  request that asks for `temperature` or `top_p` drops both.
- The native Ollama engine does not serve every JSON schema. It refuses one with
  a `pattern` (also inside a default or example value), with a `$ref` that leads
  back to itself or out of the schema, with more than 1,000 values once its
  references are followed, with more than 50 choices open at once (the entries
  of `anyOf` and `oneOf` add up, and five `enum` values count as one), or with
  `minLength`, `maxLength`, `minItems` and `maxItems` that add up to more than
  100,000. When Ollama answers 500 to a request with a schema, that is a refusal
  too. The buyer is not charged and asks another seller. The other engines
  receive the schema unchanged.
- Those limits do not apply to Ollama's `/v1` behind an `openai` engine, because
  the seller does not check which server is there. Leave `json_schema` out of
  that offer.
- With vLLM, run version 0.35.0 or later before you list `json_object` or
  `json_schema`.
- Releases up to 0.1.0-beta.19 refuse a file with `options`
  (`UNKNOWN_KEY offers[0].options`). Remove the key before you go back to one.

The decision is in [ADR 0068](adr/0068-signed-request-options.md).

#### `engine`

| Key              | Required                            | Meaning                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kind`           | yes                                 | `ollama`, `openai` or `anthropic`                                                                                                                                                                                                                                                                                                                                               |
| `url`            | yes                                 | `https`; plain `http` only for `127.0.0.1`, `localhost`, `[::1]` or `host.docker.internal`. Each engine narrows this at startup ([Engine compatibility](#engine-compatibility))                                                                                                                                                                                                 |
| `api_key_env`    | no (`anthropic`: yes)               | Name of the variable holding the provider key, at most 128 characters                                                                                                                                                                                                                                                                                                           |
| `upstream_model` | no                                  | The model name the engine expects, at most 256 characters; defaults to the offer's model as written (an alias such as `qwen3:8b` stays the alias). The validator does not check it                                                                                                                                                                                              |
| `context_tokens` | `openai`, `anthropic`: yes          | Context size, 1,024 to 2,000,000, because remote APIs do not report it. On `ollama` it is optional and sets `num_ctx`, 1,024 to 32,768; the seller uses 8,192 when it is omitted                                                                                                                                                                                                |
| `thinking`       | no (required for a non-`off` level) | `openai` only. `enable_thinking` sends `enable_thinking` and `thinking_budget` to a hosted provider that accepts them (Alibaba Model Studio's compatible mode documents `enable_thinking` for its hybrid models); `chat_template` sends `chat_template_kwargs` and `reasoning.effort` to a local server. Unset by default: the field is not sent. `disable_thinking` is removed |

The optional boolean `prompt_cache` defaults to false and is accepted only on
`openai` and `anthropic`. It controls requests to the seller's engine. It has no
effect on the buyer's price or on whether valid read counts are reported.
Providers may cache automatically. A provider that rejects either field below
may refuse generation.

- For an OpenAI-compatible API such as Mistral, the seller supplies an opaque
  `prompt_cache_key` scoped to the buyer node, model and running seller. A
  restart changes it. A shared buyer can represent multiple users. Routing hints
  cannot enforce isolation or guarantee a cache hit.
- For Anthropic Messages, the seller sets top-level `cache_control` to
  `{"type":"ephemeral"}`. Providers can charge for writes even without any
  subsequent reads. Check the provider's pricing and data policy before opting
  in.

For a Chat Completions endpoint that reports usage in its final event without
extra options, set `stream_options = false` in the `engine` table to omit the
`stream_options` extension. This keeps streaming and the requirement for a
terminal count. The default is true. Only `kind = "openai"` accepts the setting.
The [Mistral schema](https://docs.mistral.ai/api/endpoint/chat) documents
`prompt_cache_key` but does not list `stream_options`. Confirm final usage with
the chosen upstream before listing a model.

The node ignores cache hints from buyers. It keeps the provider's write counts
local. The seller guide describes
[provider caching](https://docs.gyblos.com/en/sellers/requests-at-once#provider-cache).

A larger Ollama context uses more memory.

#### `price`

Set `input_per_mtok` and `output_per_mtok` as decimal strings in USDC per
million tokens, with `currency = "USDC"`. Each priced offer can also set
`cached_input_per_mtok` for
[negotiated cache reads](payment-sessions.md#cache-reads). Omit it to use the
regular input rate, or set it to `"0"` to make measured reads free. A lower
cache rate raises the seller's
[unpaid exposure](payment-sessions.md#block-checkpoints). The same decimal rules
apply to all three fields.

- Trailing fractional zeros are dropped: `"0.10"`, `"1.50"` and `"2.0"` become
  `"0.1"`, `"1.5"` and `"2"`.
- A sign, exponent, leading zero (`"00.1"`) or empty part (`"1."`, `".5"`) is
  `NON_CANONICAL_DECIMAL`.
- More than 4 integer digits, or more than 6 decimals after dropping trailing
  zeros, is `PRICE_OUT_OF_RANGE`.
- A cache rate above `input_per_mtok` is `PRICE_OUT_OF_RANGE`.
- Input and output both zero is `PRICE_ZERO`.

Public listings and their history contain the regular input and output rates.
The seller includes `prices.cachedInputAtomicPerMtok` in the signed quote only
if it has a cache rate and the peers agree on `cache_usage_v1`. A buyer that
does not request it or a seller that does not accept it keeps the original
two-rate contract. The option also lets a free, paid or welcome answer report a
valid engine count in its [final usage](running-a-node.md#endpoint-behavior)
without a separate price. Zero means the engine reported no reads. Omission
means unknown.

For example, replace the inline `price = { ... }` entry with this table after
the offer's other fields.

```toml
[offers.price]
input_per_mtok = "0.05"
cached_input_per_mtok = "0.01"
output_per_mtok = "0.20"
currency = "USDC"
```

With a negotiated cache rate, the protocol fee and any seller discount apply to
the cached rate as well. With no discount, 5,000 input tokens including 4,000
measured reads and 500 output tokens cost 198 atomic units, versus 364 without
cache reads. The charge rounds up once after combining ordinary input, cached
input and output. The reservation covers all input at the ordinary rate. A
completed answer without a valid reported count gets no read discount. Writes
have no separate buyer price. A pinned tokenizer can verify the input count but
cannot establish how many tokens the provider reused.

Protocol v2 charges USDC atomic units (10^-6 USDC) per million tokens. Because a
price has at most 6 decimals, the conversion is exact.
`pricePerMtokToAtomicPerMtok` (from `@gyblos/node/node-config`) performs it:
`"0.1"` → `100000n`, `"1.5"` → `1500000n`, `"0.000001"` → `1n`.

#### `cost`

This optional table enables
[local earnings estimates](running-a-node.md#seller-status) on one free or paid
model. Rates are quoted USD per million tokens using the same decimal format and
bounds as `price`. Calculations assume 1 USDC equals 1 USD. The operator
supplies the rates and updates them when the provider changes its terms.

- Require `input_per_mtok` and `output_per_mtok`.
- `cached_input_per_mtok` and `cache_write_per_mtok` default to the input cost.
  Set the write cost explicitly if `engine.kind = "anthropic"` and
  `engine.prompt_cache = true`.
- Omit `target_margin_bps` to observe costs at the configured prices. Set this
  integer to 0 through 9999 on a paid offer to enforce a rate floor at load
  time. Zero targets break-even.

For example, append this to the offer in [price](#price).

```toml
[offers.cost]
input_per_mtok = "0.04"
cached_input_per_mtok = "0.004"
cache_write_per_mtok = "0.05"
output_per_mtok = "0.12"
target_margin_bps = 2000
```

In millionths of a dollar per million tokens, the minimum net rate is
`ceil(cost * 10000 / (10000 - target_margin_bps))`. Keep the higher of this
floor and the configured rate. Use the greatest of the ordinary input, write and
read costs for the regular input floor. A separate cached input price uses only
the read cost. When it is omitted, the regular price covers reads. The example
sets the net input rate to 0.0625 and leaves reads at 0.01 and output at 0.20.
The protocol fee is added after this calculation.

A discount code that would put any rate below its floor is refused before
redemption. Cost changes take effect when the seller loads the file and do not
reprice prior requests. Cost fields and targets stay out of signed public
records. Rounding, incomplete output and external billing policies can make the
realized margin differ from the target.

#### Welcome credit

Add the optional table after all the fields of the priced offer it belongs to.
This fragment opts one model into the campaign, subject to seller eligibility.

```toml
[offers.promotions]
accepts_gyblos_credits = true
daily_budget_usd = "20"
```

Enabling the switch requires a positive USD decimal string with up to six
fractional digits and a maximum of `"9007199254.740991"`. Omit the budget with a
disabled switch. An empty or missing table disables credits for that model. The
seller must use mainnet USDC, set `GYBLOS_WELCOME_CREDIT=1` and have the exact
NodeId and model designated for the campaign.

The seller reserves the maximum cost of the admitted input and requested output
in its private per-model UTC budget. The credit service checks the buyer's grant
separately. The seller releases the unused part of the local reservation after
an accepted report and counts uncertain reservations for their original day. The
[signed policy](discovery-index.md#seller-policy-declarations) can announce
eligibility even when the budget is exhausted. Neither the credit service nor
discovery receives the seller's budget or remaining balance. Ordinary paid
requests can continue. See [seller execution](free-credits.md#seller-execution)
for recovery and accounting.

Upgrade before adding `[offers.promotions]` or a model's own
`max_concurrent_requests`. Version `0.1.0-beta.20` refuses files with either
setting. Remove them before rolling back. On upgrade, opt each participating
priced offer in explicitly. Before switching an offer to free, remove
`[offers.promotions]` and any `target_margin_bps` from `[offers.cost]`.

#### `free`

`free = { daily_token_cap, per_buyer_cap, max_output_tokens }`:

| Key                 | Required | Meaning                                                                                             |
| ------------------- | -------- | --------------------------------------------------------------------------------------------------- |
| `daily_token_cap`   | yes      | Tokens the offer gives away per UTC day, across all buyers                                          |
| `per_buyer_cap`     | yes      | Tokens one buyer may use per day; not above `daily_token_cap` (`INVALID_CAP`)                       |
| `max_output_tokens` | no       | Longest answer one request may ask for; default 4,096, at most 32,768. Quotes beyond it are refused |

Caps are positive integers up to 10^12. The model's context also bounds an
answer, together with the conversation's tokens. A request carries a whole
conversation: an optional system message, then turns alternating user and
assistant, starting and ending with the user.

### Reasoning levels per model

`MODEL_CATALOG` in `packages/protocol/src/models.ts` declares the levels each
catalog model supports, from the closed set `off`, `low`, `medium`, `high`. A
model with only a thinking on/off switch uses `off` and `high`.

| Catalog id                 | Levels                  | Default | Primary source                                                                                                                                                                                       |
| -------------------------- | ----------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `qwen3-30b-a3b`            | `off`, `high`           | `off`   | [Qwen3-30B-A3B model card](https://huggingface.co/Qwen/Qwen3-30B-A3B): `enable_thinking` switch                                                                                                      |
| `qwen3-235b-a22b`          | `off`, `high`           | `off`   | [Qwen3-235B-A22B model card](https://huggingface.co/Qwen/Qwen3-235B-A22B): same switch                                                                                                               |
| `qwen3-0.6b`               | `off`, `high`           | `off`   | [Qwen3-0.6B model card](https://huggingface.co/Qwen/Qwen3-0.6B): same switch                                                                                                                         |
| `qwen3-1.7b`               | `off`, `high`           | `off`   | [Qwen3-1.7B model card](https://huggingface.co/Qwen/Qwen3-1.7B): same switch                                                                                                                         |
| `qwen3-4b`                 | `off`, `high`           | `off`   | [Qwen3-4B model card](https://huggingface.co/Qwen/Qwen3-4B): same switch                                                                                                                             |
| `qwen3-8b`                 | `off`, `high`           | `off`   | [Qwen3-8B model card](https://huggingface.co/Qwen/Qwen3-8B): same switch                                                                                                                             |
| `qwen3-14b`                | `off`, `high`           | `off`   | [Qwen3-14B model card](https://huggingface.co/Qwen/Qwen3-14B): same switch                                                                                                                           |
| `qwen3-32b`                | `off`, `high`           | `off`   | [Qwen3-32B model card](https://huggingface.co/Qwen/Qwen3-32B): same switch                                                                                                                           |
| `gpt-oss-120b`             | `low`, `medium`, `high` | `low`   | [gpt-oss model card](https://cdn.openai.com/pdf/419b6906-9da6-406c-a19d-1bb078ac7637/oai_gpt-oss_model_card.pdf) and [harmony guide](https://developers.openai.com/cookbook/articles/openai-harmony) |
| `gpt-oss-20b`              | `low`, `medium`, `high` | `low`   | Same, and the [gpt-oss-20b model card](https://huggingface.co/openai/gpt-oss-20b)                                                                                                                    |
| `llama-3.3-70b`            | `off`                   | `off`   | [Llama-3.3-70B-Instruct model card](https://huggingface.co/meta-llama/Llama-3.3-70B-Instruct): no reasoning mode                                                                                     |
| `gemma-4-26b`              | `off`, `high`           | `off`   | [gemma-4-26B-A4B-it model card](https://huggingface.co/google/gemma-4-26B-A4B-it): `<\|think\|>` token turns thinking on or off                                                                      |
| `deepseek-v4.1-flash-1214` | not verified            |         | [DeepSeek-V4.1-Flash-1214 encoding guide](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214/blob/main/encoding/README.md): effort from 1 to 100, plus a mode without thinking              |
| `kimi-k3`                  | not verified            |         | [Kimi-K3 model card](https://huggingface.co/moonshotai/Kimi-K3): always thinking, `low`, `high` or `max`                                                                                             |
| `glm-5.3-flash`            | not verified            |         | [GLM-5.3-Flash model card](https://huggingface.co/zai-org/GLM-5.3-Flash): `low`, `high` or `max`, no documented off                                                                                  |
| `qwen3.8-27b`              | not verified            |         | [Qwen3.8-27B model card](https://huggingface.co/Qwen/Qwen3.8-27B): `enable_thinking` switch plus `xhigh`, `medium` or `low` effort                                                                   |
| `inkling-2-mini`           | not verified            |         | [Inkling-2-Mini model card](https://huggingface.co/thinkingmachines/Inkling-2-Mini): reasoning effort with no documented off                                                                         |
| `qwen3.6-35b-a3b`          | not verified            |         | [Qwen3.6-35B-A3B model card](https://huggingface.co/Qwen/Qwen3.6-35B-A3B): thinking by default, `enable_thinking` switch                                                                             |
| `qwen4-35b-a3b`            | not verified            |         | [Qwen4-35B-A3B model card](https://huggingface.co/Qwen/Qwen4-35B-A3B): `xhigh`, `high`, `low` or `off` effort, `high` by default                                                                     |

| Model in the offer                          | Listed `reasoning`                                                                      | Omitted `reasoning`     |
| ------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------- |
| Catalog model with verified levels          | Every level must be supported, else `REASONING_UNSUPPORTED` at `offers[i].reasoning[j]` | The model's default     |
| Custom model, or catalog model not verified | Any list from the closed set, with the warning `REASONING_UNVERIFIED`                   | `["off"]`, same warning |

Free execution and recounted offers support only `off`. A compatible buyer can
request a non-`off` level on a paid declared session/4 offer with an
OpenAI-compatible thinking switch; when no seller offers that level, it uses the
closest lower one. The seller streams reasoning and bills it as output. Under
`off`, the `openai` and `anthropic` engines ignore reasoning the provider sends
anyway in its own field: it is never delivered and the visible answer is served.
The `ollama` engine fails the answer instead. On a paid declared offer the
seller leaves the ignored reasoning out of the bill: it subtracts the reasoning
tokens the provider reports, and bills no more output than the buyer believes
the delivered text and tool calls hold. When that lowers the bill of a complete
answer, `gyblos logs` shows `SELLER_UNDELIVERED_OUTPUT_UNBILLED` once per
payment channel. An answer paid with the free signup credit leaves it out of the
credit it spends in the same way, without that record. An answer with only
hidden reasoning fails. Older buyers may reject reasoning streams and older
sellers may only offer `off`. The thinking budgets remain unvalidated. Keep
production offers at `off` until a paid run has validated each level.

The bill is at most the tokens the buyer believes the delivered text, streamed
reasoning and tool calls hold, plus 64 tokens for the answer and for each tool
call, and at most the request's `maxTokens`. The charge never exceeds
`maxAtomic`. An output count above what the buyer believes the answer holds, or
an input count above what it believes the text it sent holds, is still paid, but
the buyer then prefers another seller at the same reasoning level or a closer
one, and three in 24 hours, without counting a small excess in the input, stop
that seller for paid requests for one hour (see [limitations](limitations.md)).
A recounted offer (the catalog's Qwen3 hybrids, `qwen3.6-35b-a3b`,
`qwen4-35b-a3b` and `deepseek-v4.1-flash-1214`) bills the tokenizer's count of
the delivered output, so hidden thinking it emits is never counted. Offer
defaults keep thinking off where a model allows it, although the Qwen3 cards
default to thinking on. gpt-oss always reasons. Its vendor default is `medium`
and the offer default is `low`. Leave it out of production while the budgets
remain unvalidated. "Not verified" means the vendor's levels do not map
one-to-one onto the closed set, so the catalog holds `null` for them.

The catalog alias for Qwen3 30B is the hybrid `qwen3:30b-a3b-q4_K_M`. Ollama's
bare `qwen3:30b-a3b` tag points at a thinking-only build that cannot turn
thinking off, so it is not an alias: `model = "qwen3:30b-a3b"` fails with
`UNKNOWN_MODEL`. Use `model = "qwen3-30b-a3b"` and set
`upstream_model = "qwen3:30b-a3b-q4_K_M"`. Because the validator does not check
`upstream_model`, pointing it at the thinking-only tag would serve a model that
ignores `off`. For the same reason there is no `qwen3:4b` alias: use
`model = "qwen3-4b"` and set `upstream_model` to the hybrid tag.

The JSON Schema checks only the closed set; the validator enforces the per-model
rule.

## Seller startup

`gyblos seller start` (`pnpm node:start` in a checkout) reads the file chosen by
[Which file is read](#which-file-is-read). Without a file, or without
`[[offers]]`, startup stops with `SELLER_OFFERS_MISSING`. Environment variables
still override the file's settings, and an invalid value stops startup with
`NODE_CONFIG_INVALID` before any engine warms up.

What the seller does with each part of the file:

| Setting                                         | Seller behavior                                                                                                                              |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `[transport]`                                   | Used                                                                                                                                         |
| `[relays]`                                      | For Iroh listeners. The token stays in the named variable. Relay errors name `GYBLOS_RELAY_TOKEN`                                            |
| `[discovery]`                                   | Used                                                                                                                                         |
| `[limits]`                                      | Used; see [Seller limits](#seller-limits)                                                                                                    |
| `[telemetry]`                                   | Used                                                                                                                                         |
| `[diagnostics]`                                 | Accepted                                                                                                                                     |
| `[[offers]]` with `free`                        | Served over the free channel with daily and per-buyer token caps                                                                             |
| `[[offers]]` with `price`                       | Sold on `node.network` over the paid stream; see [Paid offers](#paid-offers)                                                                 |
| `[node]` `data_dir`, `rpc_url`, `payout_wallet` | Refused with `SELLER_SETTING_UNSUPPORTED`: the role files own them. `GYBLOS_HOME` instead of `data_dir` is fine; `GYBLOS_RPC_URL` is ignored |
| `[buyer]`                                       | Ignored                                                                                                                                      |

The seller serves every `[[offers]]` entry, each through its engine plugin. One
entry its plugin cannot serve stops startup with that entry's code. Startup
warms the offers one at a time and starts as soon as one is ready. While none is
ready, `gyblos seller start` keeps waiting for an engine that may still be
loading (`ENGINE_UNAVAILABLE`, `ENGINE_TIMEOUT`, `ENGINE_INTERRUPTED`,
`ENGINE_RATE_LIMITED`, `ENGINE_REQUEST_REJECTED`) or for memory
(`SELLER_MEMORY_HEADROOM`): it tries again after 5 seconds, then at growing
intervals of at most a minute, without a time limit. A wrong URL or model name
looks the same as an engine that is loading, so the log and
`gyblos seller status` (`WAITING`) show the code and what to check. A rejected
request also keeps waiting, although it usually needs a settings fix. The file
is read once, so restart the seller after fixing it. With several offers, the
seller waits while any of them may still load, and shows first a code that
waiting cannot fix. When none may still load, startup stops. Once started, it
warms the offers that were not ready again every minute in the background. The
signed catalog lists only the offers that are ready: an offer leaves it while it
renews or after a failed check, and returns with its next good observation.

The daemon prints a startup refusal as one line with its code, the `[[offers]]`
entry it concerns and a hint. `gyblos seller status` shows the code until a
start succeeds.

### Engine compatibility

| Engine      | Allowed `url`                                                                                                     | Required keys                   | Usage counted by                                                                                                                                                                                                  | Readiness check                                            |
| ----------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `ollama`    | `http://127.0.0.1:PORT/` or `http://[::1]:PORT/`, no path                                                         | none; no `api_key_env`          | The pinned public tokenizer                                                                                                                                                                                       | Warmup generation and memory check                         |
| `openai`    | API base ending in its version: `https://...` on any host, or `http://127.0.0.1:PORT/v1` / `http://[::1]:PORT/v1` | `context_tokens`                | The model's pinned public tokenizer for the catalog's Qwen3 hybrid models, `qwen3.6-35b-a3b`, `qwen4-35b-a3b` and `deepseek-v4.1-flash-1214`; the provider for other models                                       | Loopback: warmup and memory check. Remote: lists the model |
| `anthropic` | API root without `/v1` (`https://api.anthropic.com`), or a literal loopback proxy                                 | `api_key_env`, `context_tokens` | The model's pinned public tokenizer for the catalog's Qwen3 hybrid models, `qwen3.6-35b-a3b`, `qwen4-35b-a3b` and `deepseek-v4.1-flash-1214`; the provider for other models, input including cached prompt tokens | `GET /v1/models/{model}`, even on loopback                 |

Every engine refuses plain `http` to `localhost`, `host.docker.internal` or any
host other than a literal loopback address, and a URL with a query or fragment,
with `SELLER_OFFER_ENGINE_UNSUPPORTED`. A LAN server needs `https`. An engine
serves reasoning `["off"]` only (`SELLER_OFFER_REASONING_UNSUPPORTED`
otherwise), except `openai` with `thinking` set and a model other than the
catalog's Qwen3 hybrids, `qwen3.6-35b-a3b`, `qwen4-35b-a3b` and
`deepseek-v4.1-flash-1214`.

`ollama`:

- Serves the pinned Qwen3 0.6B (`qwen3-0.6b` or `qwen3:0.6b`). The pulled model
  must match the pinned digest, or warmup fails and the seller is not
  advertised.
- Runs on your own Ollama at the offer's URL; the seller never starts it. Run a
  dedicated one ([Seller](running-a-node.md#seller)).
- Keep Ollama on loopback only: no `OLLAMA_HOST=0.0.0.0` and no "Expose Ollama
  to the network" app setting. Ollama has no authentication, and the seller
  cannot detect the exposure.

`openai` (vLLM, LM Studio, llama.cpp, OpenRouter, OpenAI and other
OpenAI-compatible APIs):

- The key goes only in the `Authorization` header to that base URL. It never
  follows a redirect and is never written or printed.
- A remote API is ready once it lists the model, so readiness never spends the
  seller's credit.
- Turn reasoning off on the server, for example with a non-thinking chat
  template. For the catalog's Qwen3 hybrid models, Qwen3.6, Qwen4 and DeepSeek
  V4.1 on a loopback server the seller also sends
  `chat_template_kwargs: { enable_thinking: false }`, which vLLM, SGLang and
  llama.cpp honor, and `reasoning: { effort: "none" }`, which Ollama's `/v1`
  honors. LM Studio honors neither, so turn thinking off on the server there. An
  answer whose whole budget went to hidden reasoning is refused as invalid.
- Some hosted APIs, such as Mistral's, stream a model's thinking as parts of the
  answer's content. For `off` the seller drops those parts, and the buyer gets
  only the answer. The provider still counts them against the answer limit.
- A hosted model that thinks by default can be told to stop with
  `thinking = "enable_thinking"` on its `openai` engine. For `off` the seller
  then adds `enable_thinking: false` at the top level of each request; a
  non-`off` level adds `enable_thinking: true` and a `thinking_budget` of a
  quarter (`low`), half (`medium`) or three quarters (`high`) of the request's
  answer limit, so room is always left for the answer. With a limit of 4096
  tokens that is 1024, 2048 or 3072. On a loopback server, the existing switch
  for recounted Qwen3, Qwen3.6, Qwen4 and DeepSeek V4.1 models is still sent.
  Alibaba Model Studio's compatible mode documents `enable_thinking` for its
  hybrid models; a thinking-only model cannot turn thinking off. Set the switch
  only for a provider that accepts these fields; a strict provider could refuse
  the request. A config that still sets `disable_thinking` is refused and names
  `thinking` and `reasoning` as its replacement.
- OpenAI's own API (`api.openai.com` and its regional hosts) gets
  `max_completion_tokens`; other servers get `max_tokens`.

`anthropic` (the Anthropic Messages API or a compatible one):

- A URL with a `/v1` segment anywhere in its path is refused with
  `SELLER_OFFER_ENGINE_UNSUPPORTED`, and a dot-only model name with
  `SELLER_OFFER_MODEL_UNSUPPORTED`.
- The key goes only in the `x-api-key` header to that URL.
- The adapter adds fresh `input_tokens`, `cache_creation_input_tokens` and
  `cache_read_input_tokens` once. Only the last count qualifies for the cache
  rate. A proxy that includes cached tokens in `input_tokens` and also reports
  them separately causes double counting. An unsafe total fails validation.
- A `billing_error`, or a 400 whose message names the credit balance, is quota
  exhaustion; a 529 is unavailable.
- A compatible server must implement `POST /v1/messages` and
  `GET /v1/models/{model}`. Amazon Bedrock and Google Vertex work only behind a
  gateway that serves both.

For any engine, an `api_key_env` that names an unset or empty variable stops
startup with `SELLER_OFFER_API_KEY_MISSING`. One that names a `GYBLOS_*`
variable or the relay token's variable stops it with
`SELLER_OFFER_API_KEY_UNSAFE`.

### Paid offers

A paid offer is sold on `node.network` over reusable x402 batch-settlement
channels. Buyers pay the seller's price plus the protocol fee (`PROTOCOL_FEE` in
`@gyblos/config`, 4%), rounded up. Collection is approximate in the active
split; the proposed exact-fee migration is in
[ADR 0009](adr/0009-exact-protocol-fee.md). Startup accepts a paid offer only
when:

- Its engine meters it: recounted with the model's pinned public tokenizer (the
  catalog's Qwen3 hybrid models, `qwen3.6-35b-a3b`, `qwen4-35b-a3b` and
  `deepseek-v4.1-flash-1214` have one), or the provider's declared usage, which
  the buyer accepts only within the request's byte bounds.
- The seller role was set up with a payout and payment keys
  (`SELLER_PAYMENT_ROLE_MISSING` otherwise), and the payout is neither the fee
  payer nor the authorizer key (`SELLER_PAYMENT_DESCRIPTION_INVALID`).
- The role's RPC serves the network `node.network` names and, on mainnet, the
  role's mint is mainnet USDC (`SELLER_PAYMENT_NETWORK_MISMATCH`). This is
  checked before any token account is created.
- The payout, protocol fee treasury and fee payer token accounts exist or can be
  created (`SELLER_PAYMENT_ACCOUNTS_UNAVAILABLE`).

The fee payer needs SOL on that network to prepare the payout accounts and pay
channel transaction fees. See [payment sessions](payment-sessions.md).

### Network

`node.network` selects every chain fact the seller uses, from
`@gyblos/config/chain`: the CAIP-2 network, USDC mint and default RPC (taken
from `@x402/svm`), the genesis hash, the payment-channel program, the 8004
identity registry and the Gyblos fee treasury. Without a file the network is
`devnet`. Mainnet is the default for `gyblos buyer init`, `gyblos seller init`,
new installer seller homes and a new desktop profile.
`gyblos buyer init --network devnet`, the installer's `--network devnet` and the
desktop Testnet switch select devnet; `gyblos seller init` always writes
mainnet, so edit `node.network` for a devnet seller. `gyblos setup` takes a new
role's default RPC from its mint: devnet USDC gets the devnet RPC and mainnet
USDC the mainnet RPC (`GYBLOS_RPC_URL` overrides it).

| Fact                 | `devnet`                                       | `mainnet`                                      |
| -------------------- | ---------------------------------------------- | ---------------------------------------------- |
| USDC mint            | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` |
| Default RPC          | `https://api.devnet.solana.com`                | `https://api.mainnet-beta.solana.com`          |
| Channel program      | `CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX` | `CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX` |
| 8004 program         | `8oo4J9tBB3Hna1jRQ3rWvJjojqM5DYTDJo5cejUuJy3C` | `8oo4dC4JvBLwy5tGgiH3WwK4B9PWxL9Z4XjA2jzkQMbQ` |
| 8004 root config     | `GGQfKNpXq8HchNxecLfXi8D7xz9PDppdPAPgr5Fx4Nvd` | `FkmKMw5a8HfE733zJ1qCaLVNR7iMFFhEU5dHWxkfBCue` |
| 8004 registry config | `Djy4TKPvFyEumcVTDCqJUHWErKqcaeRj4ULWwaPkedor` | `BXnjUb5ZqEXovwTCrRzh6JPRxFydprLERJV2JJyCFZUz` |
| 8004 collection      | `6CTyGPcn8dMwKEqgtvx2XCpkGUd7uqCVK6937RSM5bhA` | `DbjsWo7iUs7QZyJxLgNyVxvAAjQZCXroJHoGok8h8Umg` |
| Gyblos fee treasury  | `4Ui1dfvqbFx9CtjXNcKajHdr7aKT1nbYRiYjB1s7umNy` | `4Ui1dfvqbFx9CtjXNcKajHdr7aKT1nbYRiYjB1s7umNy` |

The mainnet 8004 accounts were read from that program's `root_config`; a test
derives the root and registry config addresses from each program. Mainnet reuses
the current fee treasury address for now (founder decision, 2026-11-29). A
network without a configured fee treasury is refused; there is no fallback to
devnet. The payment-channel program's own treasury, which receives escrow
surplus, comes from the SDK for each network (`UPTO_PROGRAM.treasuryOwners` in
`x402-upto-metered`).

`network = "mainnet"` is the live network, open since 2026-12-09 with open
seller registration. On mainnet:

- Each payment channel opens with 1 USDC. For safety, 1 USDC is also the maximum
  for now; the buyer can lower it to 0.01 USDC. Choosing a higher amount is
  planned. The maximum is `BATCH_SESSION_DEFAULTS.maxDepositAtomic`, and on
  mainnet also `MAINNET_PILOT_MAX_USDC_ATOMIC`. Channels use mainnet USDC only.
  Buyer and seller each refuse other terms when the session is created.
- The seller is set up with the mainnet USDC mint in a new home, with new keys
  (`gyblos setup --role seller --mint EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`;
  setup never changes the mint of an existing role), and an RPC that serves
  mainnet: set `GYBLOS_RPC_URL` before setup, or run `gyblos seller rpc set`,
  which takes the network from the role's mint. The public mainnet RPC is rate
  limited; a provider key belongs in the RPC URL the role file keeps, never in
  `config.toml`.
- `gyblos seller register` registers in the mainnet 8004 registry, paid by the
  owner in real SOL (about 0.01 SOL, once). It refuses with
  `REGISTER_NETWORK_MISMATCH`, before it contacts the index or signs anything, a
  role that does not sell mainnet USDC or a `discovery.url` that is the devnet
  index.
- Free offers need no payment keys and work as on devnet. A paid offer needs a
  price above zero (`PRICE_ZERO`); a free offer is the zero-price listing.
- The fee payer holds real SOL.

### Startup codes

| Code                                                                               | Cause                                                                                                                                              |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_CONFIG_INVALID`                                                              | The file or environment is invalid; run `gyblos config validate` for details                                                                       |
| `SELLER_SETTING_UNSUPPORTED`                                                       | The file sets `node.data_dir`, `node.rpc_url` or `node.payout_wallet`                                                                              |
| `SELLER_ROLE_MISSING`                                                              | This home has no seller keys yet; `gyblos doctor` prints the setup command                                                                         |
| `SELLER_ROLE_NOT_SELLER`                                                           | This home holds a buyer role; a seller needs its own `GYBLOS_HOME`                                                                                 |
| `ROLE_KEYS_MISSING`                                                                | A key file of this home is missing; restore it from a backup, because setup cannot create the same key again                                       |
| `PAYMENT_SESSION_UNAVAILABLE`                                                      | The payment records are in use by another seller on the same home, or cannot be read. Never delete them                                            |
| `PAYMENT_SESSION_UNVERIFIED`, `PAYMENT_SESSION_BINDING`, `PAYMENT_SESSION_INVALID` | A payment record could not be verified: it may be missing or damaged, or Solana did not answer. Keep every file                                    |
| `SELLER_OFFERS_MISSING`                                                            | No file, or no `[[offers]]`                                                                                                                        |
| `SELLER_OFFER_MODEL_UNSUPPORTED`                                                   | The engine cannot serve this model                                                                                                                 |
| `SELLER_OFFER_ENGINE_UNSUPPORTED`                                                  | The engine URL or kind is not allowed for this engine                                                                                              |
| `SELLER_OFFER_REASONING_UNSUPPORTED`                                               | A reasoning level the engine can't serve                                                                                                           |
| `SELLER_OFFER_API_KEY_MISSING`                                                     | `api_key_env` is required, or names an unset or empty variable                                                                                     |
| `SELLER_OFFER_API_KEY_UNSAFE`                                                      | `api_key_env` names a `GYBLOS_*` variable or the relay token's variable                                                                            |
| `SELLER_PAID_EXECUTION_UNAVAILABLE`                                                | A paid offer, but the caller wired no payment server (a library caller of `@gyblos/node`)                                                          |
| `SELLER_PAYMENT_ROLE_MISSING`                                                      | A paid offer on a role without a payout and payment keys                                                                                           |
| `SELLER_PAYMENT_DESCRIPTION_INVALID`                                               | The payout is the fee payer or authorizer key                                                                                                      |
| `SELLER_PAYMENT_NETWORK_MISMATCH`                                                  | The role's RPC is not on `node.network`, or a mainnet role does not sell mainnet USDC                                                              |
| `SELLER_PAYMENT_ACCOUNTS_UNAVAILABLE`                                              | A payout, treasury or fee payer token account is missing and could not be created, or is frozen                                                    |
| `SELLER_MEMORY_HEADROOM`                                                           | While no offer is ready: this machine or the service memory limit has under 1.5 GiB free (0.5 GiB for an `openai` engine). The seller waits for it |
| `SELLER_ENGINE_WARMUP_FAILED`                                                      | The private check of an engine failed for a reason without an `ENGINE_*` code; `engine-readiness.json` holds it                                    |
| `SELLER_TLS_INVALID`                                                               | Check the HTTPS certificate, hostname, private key and file permissions under the seller role.                                                     |
| `SELLER_RELAY_OFFLINE`                                                             | After the file is accepted: no Gyblos relay answered within 30 s. Check internet access (HTTPS and UDP 7842) or a refused relay token              |

## Seller limits

`[limits]` sets how much one seller accepts. Each key is optional. Counts are
integers starting at 1 except `session_window`, which starts at 2. A value out
of range is `INVALID_LIMIT`, and startup stops with `NODE_CONFIG_INVALID`.

| Key                          | Default           | Ceiling | Meaning                                                                               |
| ---------------------------- | ----------------- | ------- | ------------------------------------------------------------------------------------- |
| `max_concurrent_requests`    | unset             | 500     | Shared limit on simultaneous requests across all free, credit and paid seller offers. |
| `max_connections`            | 8                 | 64      | Open buyer connections in total                                                       |
| `requests_per_minute`        | 120 paid, 30 free | 120     | Requests per buyer NodeId per minute; a value in the file applies to both             |
| `global_requests_per_minute` | 330               | 1024    | Requests per minute across all buyers                                                 |
| `max_free_buyers_per_day`    | 1024              | 65536   | Distinct buyers served free per UTC day, across all free offers                       |
| `max_sessions`               | 16                | 16      | Open reusable payment sessions; see [payment sessions](payment-sessions.md#capacity)  |
| `session_window`             | unset             | 500     | Maximum simultaneous paid requests per negotiated channel                             |

The seller-wide `[limits]` table accepts `max_concurrent_requests` from 1
to 500. A single `[[offers]]` entry accepts 1 through 16. Free, paid and
welcome-credit traffic share the same capacity.

| Configuration     | Seller ceiling                                                   | Model ceiling                                                                   |
| ----------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Neither limit     | Number of offers, at most 16                                     | 1 per offer                                                                     |
| Seller limit only | Configured total                                                 | Any model can use all available places                                          |
| Model limits only | Sum of offer limits, counting 1 for an omitted limit, at most 16 | Configured value or 1                                                           |
| Both              | Configured total                                                 | Lower of model and seller limits, or the seller limit for an unconfigured model |

For example, with a seller limit of 5 and two models limited to 2 and 4, two
requests for the first leave three places for the second. Setting the seller
limit to 1 serializes all offers. Engines must support the effective
concurrency. If several models share an engine or GPU, size the seller limit
accordingly. A full model can refuse a quote while another model still serves
traffic. When the seller is full, all offers refuse new work before reservation.
The public catalog stays listed. Buyers can request the
[signed declaration](discovery-index.md#seller-policy-declarations) for the
effective ceilings. It does not track occupancy.

Omitting `session_window` keeps the sequential `session/4` and `session/6`
paths. Setting `session_window = 4` permits a window of up to four on a new
channel. Allowed values are 2 through 500. Both peers must negotiate `session/7`
for an eligible paid offer with recounted usage and no callable tools. Engine
capacity, transport limits and `max_sessions` apply independently.

An existing buyer and seller keep one channel with its original negotiated
terms. Before changing or removing the window or downgrading, finish active
requests, close affected channels and reconcile outstanding payments. After
final settlement, the same peers can negotiate a different width on the next
channel without resetting their identities or their spending history.

Above one simultaneous request, omitted keys are derived from capacity.

- `max_connections` defaults to 4 per place, bounded between 8 and 64. If you
  configure a seller or model limit, allow at least 3 connections per place for
  the first 16. From 16 places up, the minimum stays at 48. With neither limit
  set, a lower value is accepted. Without a seller-wide limit,
  `global_requests_per_minute` in the file caps the derived connection pool. A
  pool below the minimum for explicit model limits fails with `INVALID_LIMIT`.
- `global_requests_per_minute` covers that pool, plus one paying buyer at its
  higher limit for each request answered at once, so it can exceed the 1,024
  ceiling, which applies only to a value in the file. From 9 requests on, no
  value in the file covers the default pool: leave the key out, or set a lower
  `max_connections` or `requests_per_minute`.
- The transport budgets two concurrent operations per place. Control operations
  are capped at 32. For paid streams on a negotiated window, the seller uses the
  generation ceiling instead of the control-operation limit.

The reasons are in [ADR 0049](adr/0049-seller-generation-slots.md).

`long_requests` is the one boolean key: `true` by default. `false` refuses paid
requests above 128 output tokens or 64 KiB of input before any deposit, so
buyers send them to another seller; shorter requests are unaffected. Any other
type is `WRONG_TYPE`. See [payment sessions](payment-sessions.md#long-requests)
for the deadlines and the per-buyer limit on unpaid requests.

```toml
[limits]
max_connections = 16
requests_per_minute = 60
global_requests_per_minute = 1024
```

Without `requests_per_minute`, a buyer gets 30 requests per minute, and up to
120 when the seller answers and charges them. An answer that was not charged,
free or refused, counts towards the 30. A value in the file is one limit for
free and paid requests. The reasons are in
[ADR 0060](adr/0060-requests-per-minute-of-a-paying-buyer.md).

Each buyer that holds a control connection reserves `requests_per_minute` (30
when the file omits it) from the global budget, and a paying buyer goes above
that only with what nobody reserved, so the budget must cover a full pool:
`max_connections × requests_per_minute ≤ global_requests_per_minute`, using the
default for any key the file omits (the defaults give 8 × 30 = 240 ≤ 330).
Otherwise later buyers would be refused and one buyer could hold the whole
budget. The file is then refused with `INVALID_LIMIT` on the first key it sets
among `global_requests_per_minute`, `requests_per_minute` and `max_connections`.
The editor schema cannot check this rule; `config validate` does.

Only executions count as requests. Control queries before one (catalog,
presence, quote) and receipt calls after it do not count against this budget or
hold a generation slot. Their own per-buyer admission bounds them: 5 per second
and 4 at a time. So 30 per minute means 30 answers per buyer.

A buyer that reaches its limit is refused with the time left, at most one
minute. It does not count as a failure of the seller: the buyer uses another
seller or waits ([buyer routing](payment-sessions.md#buyer-routing)).

A free request costs up to four connections (control, execution, one or two
receipt calls), and each is attempted twice before its handshake (QUIC address
validation). A paid request on an open channel costs two. So the
connection-attempt limits are four per free request and two per paid request
above those (300 per buyer by default), and twice that before the handshake (600
per source and 4,800 in total by default). They rise with a raised rate and
never fall below their built-in values. Answering more than one request at a
time raises only the total, through the global budget, and not the limits per
buyer and per source: buyers connected directly from one address share about 75
free requests per minute, so raise `requests_per_minute` above 75 when many of
yours do, together with `global_requests_per_minute` if it is in the file or the
seller answers one request at a time. Relayed buyers are counted one by one. Up
to 8 handshakes are pending at once, whatever `max_connections` is, so a large
pool fills gradually.

Fixed values, not configurable:

- Each buyer has one request in flight. A seller that answers one request at a
  time also gives all paid calls one turn; with more, each buyer has its own.
- Each buyer keeps one control and one data connection. The stop notice, a
  top-up and receipts use their own. Questions asked at the same time share the
  control connection and take turns on it. A buyer that switches a channel
  between checkpointed and whole-response requests closes one data connection
  before it opens the other. A new paid connection replaces the same buyer's
  previous one when it sends its first request and no request is being served on
  the previous one, so a buyer that ended without closing its connection can pay
  again at once. A connection with a request in progress is never replaced.
- Up to 4 connections per buyer, and 8 in total, can wait for that first request
  for 30 seconds next to the connections that `max_connections` counts. One more
  replaces the previous connection at once.
- Wire sizes and deadlines protect the protocol, not capacity.

`[limits]` is file-only: no `GYBLOS_*` variable sets it, and the buyer ignores
it. `gyblos doctor` prints the limits the seller will serve with.

## Seller preflight (`gyblos doctor`)

```sh
pnpm gyblos doctor                         # reads the file gyblos seller start reads
GYBLOS_CONFIG=my.toml pnpm gyblos doctor   # the file gyblos seller start will read with this variable
pnpm gyblos doctor --online                # also calls remote engine APIs, checks payment accounts and the clock
```

`doctor` has no `--config` flag: it reads exactly the file `gyblos seller start`
reads, so a passing doctor and a starting seller never look at different files.
It runs, read-only, the checks startup would fail on, and prints one line per
check (`OK`, `WARN` or `FAIL`) with a static code and a hint:

| Check         | What it verifies                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config`      | The file and environment as seller startup reads them, with the same [startup codes](#startup-codes); file problems are listed with their key paths                                                                                                                                                                                                                                                                                                                                   |
| `home`        | No legacy `.local` layout under the role or tokenizer directories                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `role`        | The seller `role.json` exists and is valid (`ROLE_MISSING` prints the exact `gyblos setup` command)                                                                                                                                                                                                                                                                                                                                                                                   |
| `keys`        | The owner and node key files are regular, non-symlinked files owned by you with mode 0600. Metadata only, so a corrupt key is found only at startup                                                                                                                                                                                                                                                                                                                                   |
| `sequence`    | The seller directory is mode 0700 and its public-sequence file is valid for this node. A sequence lock that the seller will not replace fails, because it blocks every publication; inspect it, never delete it blindly                                                                                                                                                                                                                                                               |
| `tokenizer`   | Every recounted offer's pinned tokenizer files are present and match their hashes (`TOKENIZER_UNAVAILABLE` hints `node:tokenizer`, or the command with `--model` for another profile); `NOT_NEEDED` when every offer's usage is declared by its provider                                                                                                                                                                                                                              |
| `engine[N]`   | One line per `[[offers]]` entry N, counted from 1: the engine answers at its URL with its model, without generating. Fails only when no offer's engine answers; otherwise warns (`ENGINE_UNAVAILABLE`, `ENGINE_TIMEOUT`). A remote API is called only with `--online`, because the call carries its API key; without it the line warns `REMOTE_ENGINE_NOT_CHECKED`. A local engine on Linux also needs cgroup v2 with its memory controller, or the line reports `CGROUP_V2_REQUIRED` |
| `capacity[N]` | Only with `max_concurrent_requests` above 1 and a loopback `openai` engine that reports its own limit: llama.cpp (`total_slots` in `/props`) or SGLang (`max_running_requests` in `/server_info`). `ENGINE_LIMIT_LOWER` warns when that limit is lower. vLLM and Ollama report none, so there is no line for them                                                                                                                                                                     |
| `relays`      | Iroh modes validate relay settings without printing the token                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `payments`    | Only with a paid offer: the payout and payment keys, as startup checks them. With `--online`, also that the role's RPC serves the seller's network and the token accounts: warns `PAYMENT_ACCOUNTS_MISSING` (startup creates them) or `PAYMENT_ACCOUNTS_UNCHECKED` (no answer), fails `PAYMENT_ACCOUNTS_UNUSABLE` (frozen or not a token account)                                                                                                                                     |
| `credits`     | Only when a designated mainnet seller sets `GYBLOS_WELCOME_CREDIT=1` and none of its designated models accepts credits: warns `CREDITS_NOT_ACCEPTED`. [Seller execution](free-credits.md#seller-execution) shows the section to add                                                                                                                                                                                                                                                   |
| `clock`       | Only with `--online` and publication on: this clock against the discovery index's HTTP `Date` header. `CLOCK_SKEWED` warns when it is over 2 s off; buyers and the index refuse records issued over 5 s ahead, so turn on automatic time sync (NTP). `CLOCK_UNCHECKED` when the index gives no time or answers in over 1 s                                                                                                                                                            |

For HTTPS modes, doctor checks the files under the seller role, their
permissions, certificate dates, the hostname and the matching private key.
`SELLER_TLS_INVALID` requires fixing the local certificate setup. Also check the
forwarded public port separately from a compatible buyer.

For paid offers, `doctor --online` warns with `FEE_PAYER_UNFUNDED` below 0.01
SOL on the seller's network if the token accounts are ready or missing. That
code fails the check only when the balance is zero and startup must create token
accounts. This warning threshold is not a cost estimate. The check also fails
with `FEE_PAYER_RENT` when the balance is below the rent of one new channel and
its token account, the fee payer's own rent minimum and the opening's fees; the
seller then refuses new channel openings until the fee payer is funded. If the
balance read fails, the token-account verdict is unchanged.

It then prints the seller's public **NodeId, owner and fee payer** addresses
from `role.json`, and the effective [seller limits](#seller-limits). The exit
code is 0 when no check fails (warnings do not fail) and 1 otherwise.

`doctor` starts, spawns, sends and writes nothing. It never prints the home
location, the RPC URL, the relay token, an API key or key material. It reaches
only each offer's loopback engine URL, plus, with `--online`, each remote
engine's model list, the role's RPC and the discovery index origin. Memory
headroom, key contents and the NodeId matching `node.key` are checked at startup
only.

## Issue codes

Errors (`NODE_CONFIG_ISSUE_CODES` in `packages/node/src/constants.ts`):
`TOML_SYNTAX`, `FILE_NOT_FOUND`, `FILE_UNREADABLE`, `FILE_TOO_LARGE`,
`UNKNOWN_KEY`, `MISSING_KEY`, `WRONG_TYPE`, `INVALID_VALUE`,
`UNSUPPORTED_VERSION`, `INVALID_ADDRESS`, `INVALID_URL`, `INSECURE_URL`,
`INVALID_ENV_NAME`, `INLINE_SECRET`, `DUPLICATE_VALUE`, `TOO_MANY`,
`UNKNOWN_MODEL`, `NON_CANONICAL_DECIMAL`, `PRICE_OUT_OF_RANGE`, `PRICE_ZERO`,
`PRICING_CONFLICT`, `PRICING_MISSING`, `INVALID_CAP`, `RELAY_ONLY_CONFLICT`,
`INVALID_LIMIT`, `REASONING_UNSUPPORTED`, `REMOVED_KEY`,
`REASONING_NEEDS_THINKING`.

Warnings (`NODE_CONFIG_WARNING_CODES`): `ENV_SWITCH_NOT_STRICT` (a switch
variable other than `1` or `0`), `REASONING_UNVERIFIED` (an offer whose levels
cannot be checked against the catalog) and `CUSTOM_MODEL_NOW_IN_CATALOG` (an
offer still marked `custom = true` for a model the catalog now lists; it is
served as the catalog model, so remove the flag).

## Editor support and examples

The JSON Schema is
[packages/node/schemas/gyblos.schema.json](../packages/node/schemas/gyblos.schema.json)
(draft-07). The examples start with a `#:schema` comment, which TOML editors
based on Taplo (such as Even Better TOML) use for completion and inline errors.
The schema cannot express a few cross-field rules: a per-buyer cap above the
daily cap, a model offered twice through an alias, relays that are equal after
normalization, the request budget in `[limits]` and the reasoning levels a
catalog model supports. `gyblos config validate` is authoritative.

Every example is valid. Their `#:schema` line is relative to this repository; in
a copy elsewhere, update or delete it.

| File                                                                    | Shows                                                       | Starts the seller as written |
| ----------------------------------------------------------------------- | ----------------------------------------------------------- | ---------------------------- |
| [examples/seller-daemon.toml](../examples/seller-daemon.toml)           | One free Qwen3 0.6B offer on a dedicated loopback Ollama    | yes                          |
| [examples/seller-docker.toml](../examples/seller-docker.toml)           | The same in Docker (`compose.yaml`)                         | yes                          |
| [examples/openai-free.toml](../examples/openai-free.toml)               | A free offer from any OpenAI-compatible API                 | yes                          |
| [examples/anthropic-free.toml](../examples/anthropic-free.toml)         | A free offer from the Anthropic API                         | yes                          |
| [examples/ollama-local.toml](../examples/ollama-local.toml)             | One model from an Ollama on this machine                    | no                           |
| [examples/lm-studio.toml](../examples/lm-studio.toml)                   | LM Studio's OpenAI-compatible server, gpt-oss effort levels | no                           |
| [examples/openai-reseller.toml](../examples/openai-reseller.toml)       | Reselling an OpenAI-compatible API with `api_key_env`       | no                           |
| [examples/anthropic-reseller.toml](../examples/anthropic-reseller.toml) | An Anthropic-compatible API and a custom model              | no                           |
| [examples/free-offer.toml](../examples/free-offer.toml)                 | A free offer with caps, Docker host engine, publication off | no                           |
| [examples/multi-model.toml](../examples/multi-model.toml)               | Several models on one node                                  | no                           |

The examples marked "no" are valid files that the seller refuses at startup:
they set `[node]` keys the role files own (`SELLER_SETTING_UNSUPPORTED`) or list
levels unsupported by the engine (`SELLER_OFFER_REASONING_UNSUPPORTED`). The
custom models in `anthropic-free.toml` and `anthropic-reseller.toml` validate
with the `REASONING_UNVERIFIED` warning.

## Library entry points

- `@gyblos/node/node-config`: `parseNodeConfig`, `validateNodeConfig`,
  `readNodeConfigFile`, `pricePerMtokToAtomicPerMtok` and the `NodeConfig` type;
  a valid result also carries `warnings`.
- `@gyblos/node/node-config-file`: `nodeConfigPath` and `readStartupConfig`, the
  one rule for which file is read.
- `@gyblos/node/node-config-resolve`: `resolveNodeConfig({ file, env, flags })`,
  which returns settings, origins, secret references and warnings, or issues.
