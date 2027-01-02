# Buyer API keys

A buyer API key lets a client such as a coding agent use your local buyer with a
lifetime spending limit. Two credentials are involved:

- The **operator token** is the local buyer's private credential. The desktop
  app keeps it in its main process. Only the operator can create or revoke keys,
  and it must never be given to a tool.
- A **delegated key** (`gyb_...`) is what you give a client. The buyer enforces
  its spending limit itself, independently of the app.

You create and manage keys in the [desktop app](desktop.md). Keep the app and
its local buyer running while a client uses a key. Paid requests also need the
desktop wallet unlocked since the app started. The app unlocks an existing
wallet at startup; if it stays locked, paid requests fail with
`PAID_BUYER_PAYER_LOCKED` before anything is sent. Keys are bound to the paying
wallet, so the local buyer keeps that wallet once a key has spent (see
[Paying wallet](desktop.md#paying-wallet)).

Each key can hold up to 16 chat requests, running or waiting in line, and the
endpoint up to 32 ([Questions in line](payment-sessions.md#questions-in-line)).
A request waiting in line keeps its cancellation signal, and acquires its
delegated-key operation only when dispatched. After a possible free send, safe
failover can retry a lost connection or a local read timeout before the first
visible output using only signed free quotes. A request that waits ten minutes
in line returns HTTP 504 with `gyblos_never_sent: true`, unless its stream
already started, and can safely be retried.

The
[local buyer API](https://docs.gyblos.com/en/reference/local-buyer-api#cache-reads)
defines input totals for Chat Completions, Responses and Anthropic Messages.
Treat a missing cache measurement as unknown. Responses always carries the
field, as the OpenAI format requires, with zero when nothing was measured. Cache
counts alone never authorize a different price or a larger key limit.

## Create a key

1. The app starts its own local buyer. If it is not running, open **Billing →
   Limits → Manage chat budget** and choose **Retry local buyer** or **Connect a
   running buyer**.
2. Open **API keys**, the first screen. With keys already in the list, choose
   **Create API key**.
3. Choose where you will use the key, check the **Name** and pick a **Spending
   limit** in USDC. It starts at 1 USDC. **Free only** sets a limit of `0`,
   which allows free models only.
4. Choose **Create API key**.
5. In **API key created**, choose **Copy API key**. This is the only time the
   full key is copied.

The **API keys** table lists each key with its name, a masked preview
(`gyb_••••abcd`, the last four characters of the secret), usage against its
limit and two actions: **Connect a tool** (link icon) and **Manage** (gear
icon). **Manage** opens the key's limit and **Revoke key**. A key's limit has no
automatic reset and cannot be raised later; create a new key for more spending.
A buyer holds at most 32 keys. A key whose limit is `0` shows **Free only**. The
app never shows the full key again. The full key can be copied only while that
creation step is open and within 10 minutes after creation. After a restart it
cannot be copied. A key created by an earlier version shows `gyb_••••` with no
characters after it. The secret never enters status replies, a tool's settings
file or chat history. The app stores the key in a private key file as soon as it
is created, so it can be connected after a restart unless that save fails (see
below); each connected tool gets its own copy in its private key file.

The app's own buyer listens on the fixed loopback port `4033`
(`packages/config/src/hosts.ts`), so its Base URL survives restarts. If the port
is taken, startup fails. Free the port and choose **Retry local buyer** under
**Billing → Limits → Manage chat budget**; the app never picks another port. A
separately running buyer that the user connects explicitly keeps its own Base
URL. Configurations written by versions that used a changing port must be copied
or written again once.

Clients send the key as a bearer token to the Base URL:

```sh
curl "$BASE_URL/models" -H "Authorization: Bearer $GYBLOS_API_KEY"
```

Replace `BASE_URL` with the **OpenAI compatible** URL shown in **API keys**, and
set `GYBLOS_API_KEY` to the copied key. A client may send the same key in both
`Authorization: Bearer` and `x-api-key`; sending two different credentials in
one request is rejected.

The supported interfaces are OpenAI Chat Completions, OpenAI Responses and
Anthropic Messages, including text history and streaming. Tool requests need a
compatible seller and execution policy. The buyer rejects unsupported options
before it sends the prompt. Listing models needs the key but does not consume
its limit.

## Connect a coding agent

1. In **Connect agents**, choose the tool under **Choose your coding tool** (or
   the link button beside a key, which selects that key).
2. Pick the key in the first step.
3. Choose **Connect OpenCode**, **Connect Codex**, **Connect Pi** or **Connect
   Claude Code**. For **Other tools**, copy the key when you create it and the
   base URL from **API keys**.

The app reads `GET /v1/models` from the same local buyer and configures every
model it serves, with its output limit. That list is the network catalog the key
can use, plus any `[[models]]` routes in the buyer's configuration. A buyer with
a pinned seller and no `catalog_models` lists only what it is configured to
serve. No model is chosen as a default. An empty, invalid or unavailable list
stops setup; no model is invented.

The main process writes the key to a private key file when the key is created,
and writes a copy for each tool you connect, pointing that tool at it:

- Key files live in the desktop profile: `agent-keys/<key id>.key` at creation,
  and `agent-keys/<tool>-<key id>.key` for each connected tool
  (`desktopAgentPaths` in `packages/config/src/home-desktop.ts`). This is the
  app's `userData` folder shared by both networks, not a per-network profile,
  because each tool has one settings file for both. The folder is created
  owner-only (mode `0700`; on Windows an ACL for this account, SYSTEM and
  Administrators, verified before every read or write) and each file is written
  atomically with mode `0600` by `@gyblos/runtime/private-file`.
- OpenCode gets `"apiKey": "{file:<key file>}"` (forward slashes on Windows).
  Codex gets a `[model_providers.gyblos.auth]` command and no `env_key` or
  `requires_openai_auth`. pi gets `"apiKey": "!<command>"`. Claude Code gets a
  Gyblos-owned `claude-code.json` in the desktop profile with
  `ANTHROPIC_BASE_URL`, the model variables and an `apiKeyHelper`; the app shows
  `claude --settings "<that file>"` and never touches `~/.claude/settings.json`.
- The command prints the key file: `/bin/cat '<path>'` on macOS and Linux, and
  the absolute
  `powershell.exe -NoProfile -NonInteractive -Command "Get-Content -Raw -LiteralPath '<path>'"`
  on Windows, which works from both cmd and Git Bash. Paths with quotes, `$`,
  `%`, `!`, braces, typographic single quotes or control and line-break
  characters are refused rather than escaped.
- Connecting a tool with another key removes that tool's previous key file.
  Every status refresh removes the key files of revoked keys. A key created by
  this version connects again after a restart from its own key file. A key with
  no key file, such as a key created by an earlier version that was never
  connected, is refused until you create a new key. If the key file cannot be
  saved when the key is created, the app shows a notice until the file is saved.
  The notice stays only while the app is open with that buyer selected; a
  restart, a switch to another network, or a switch to a buyer that uses another
  USDC token clears it and discards the unsaved key; any other switch of buyer
  only hides it. Status refreshes do not retry the save. Creating, revoking or
  connecting the key saves it again while the app stays open. A restart before
  that may leave the key without a file, so Gyblos may be unable to connect it.
  Connecting a tool also writes that tool's own file, which works after a
  restart.
- The renderer receives only file paths (settings, key file, backup and Codex
  profiles) and, for Claude Code, the exact `claude --settings "<file>"`
  command.
- Each tool sends the reasoning level the user picks in it. OpenCode's models
  carry `reasoning: true`, and `low`, `medium` and `high` as `variants`, because
  OpenCode 1 lists no levels for some families, such as Qwen; pi's models carry
  `reasoning`, `supportsReasoningEffort` and a `thinkingLevelMap`; Claude Code
  gets `CLAUDE_CODE_ALWAYS_ENABLE_EFFORT`. Codex needs no setting. With no level
  picked, Claude Code asks for `high` and pi for `medium`; Codex and OpenCode
  ask for none ([ADR 0059](adr/0059-reasoning-levels-from-agents.md)).
- OpenCode's automatic conversation titles are disabled in the generated
  configuration; otherwise every new session would make an extra charged
  request. Other OpenCode agent settings are preserved.
- Writes use the CLI's atomic writer. It preserves other settings, keeps the
  first `.before-gyblos` backup and publishes private settings and profile
  files. It refuses user-created symlinks along the destination path, files with
  extra hard links and tool folders other accounts can write to. Only root-owned
  intermediate directory links are trusted on POSIX. Newly created tool folders
  use mode 0700 and published files use 0600 on macOS and Linux. On Windows the
  writer checks the destination ACL and refuses a shared folder or file. It
  never resets the permissions of an existing tool folder. A refused settings
  file leaves no new key file.
- Codex gets its provider in `config.toml` plus one managed profile file per
  model beside it, using the Responses interface with HTTP and stream retries
  off, because a retry would resend the prompt. Each file is replaced
  atomically, but not all of them together: a write that fails midway (a full
  disk, a read-only directory) can leave some files updated, and running the
  command again finishes the job.
- Each model keeps the context size the authenticated buyer reports. Without
  one, the configuration falls back to 8,192 context tokens and at most 4,096
  output tokens, or the buyer's lower output limit
  (`packages/node/src/agent-setup-constants.ts`). Codex profiles carry this
  limit so compaction starts earlier. The fallback is not a verified seller
  capacity: the buyer lowers `max_tokens` to fit the chosen seller, and a
  conversation that does not fit gets a full-context error
  (`context_length_exceeded`, or `prompt is too long` in the Anthropic format)
  so the tool compacts it ([running-a-node.md](running-a-node.md)).
- A refused key gets 401 `PAID_BUYER_UNAUTHORIZED`, whose message tells the user
  that the key was not issued by this buyer or is for the other network and, for
  app users, to press **Connect again** in the app. The same text reaches
  `gyblos buyer` callers, so it names the app only conditionally.

The `gyblos buyer agent` command names an environment variable in its
configuration (`--token-env`) and reads the context sizes from the running
buyer.

No extra inference server starts. Switching models uses the same buyer, key and
limits.

## Automatic seller selection from a checkout

The desktop app sets Auto in **Billing → Overview → Paid models**. From a
checkout, `pnpm buyer:auto` sets the same buyer policy. Use the same
`GYBLOS_HOME` as the buyer that serves your coding tool, give the maximum input
and output prices in USDC per million tokens, then restart the buyer:

```sh
pnpm buyer:auto 0.052 0.208
```

The buyer needs open discovery with no pinned or configured seller, a channel
policy and a positive per-response limit. An owner request can open a channel
with another seller within the wallet balance, the continue limit and
`max_channels`. With continuation enabled by the owner, a delegated request can
replace an exhausted healthy channel with the same seller, subject to the
continue limit (live channels only), the full per-channel deposit and the key's
remaining allowance. It can also open a new channel with a seller whose channel
is full, expired or was closed by the seller, with or without a continue limit.
After the owner closes a channel by hand, a key without a continue limit waits
for a question from the owner, unless that channel was never charged or the
buyer already freed its row in a full list of 16 sellers. Other replacements
require owner review. `pnpm buyer:auto off` returns Auto to free offers only;
restart the buyer afterwards.

## Errors a client sees

| Code                              | HTTP                                                        | Meaning                                                                                                                                                                                                                                         |
| --------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BUYER_KEY_LIMIT_REACHED`         | 400                                                         | The key's remaining limit cannot cover this request; nothing was sent                                                                                                                                                                           |
| `PAID_BUYER_BALANCE_FREEING`      | 429                                                         | An idle channel could not be checked or closed in time, so the request was not sent; the channel may still be closing. Send the request again later.                                                                                            |
| `PAID_BUYER_SELLER_PAUSED`        | 429                                                         | The seller is not taking paid questions from this buyer right now; nothing was sent. It takes them again within an hour. Use another seller until then.                                                                                         |
| `PAID_BUYER_SELLER_STOPPED`       | 503                                                         | This buyer paused the only seller that could answer, because its bills looked too high; nothing was sent or charged. The text gives the minutes left and `Retry-After` the seconds.                                                             |
| `SELLER_VERIFICATION_UNAVAILABLE` | 503                                                         | The network did not answer the check of the seller's identity; nothing was sent or charged. Send the request again in a moment.                                                                                                                 |
| `SELLER_RATE_LIMITED`             | 429                                                         | This buyer reached the seller's requests per minute, and no other seller could answer in the time of the request; nothing was sent. `Retry-After` says when to send it again.                                                                   |
| `INSUFFICIENT_WALLET_BALANCE`     | 402                                                         | The wallet cannot fund the channel deposit; nothing was sent or signed. The body carries `required_atomic`, `balance_atomic`, `network`, `mint`, `deposit_address` (public address) and `gyblos_never_sent: true`, with `x-should-retry: false` |
| `BUYER_KEY_REVOKED`               | 403                                                         | The key was revoked; nothing was charged                                                                                                                                                                                                        |
| `BUYER_KEY_NEEDS_REVIEW`          | 503 (Chat Completions, Anthropic Messages), 400 (Responses) | The key ledger could not be saved, or a reservation is unclear.                                                                                                                                                                                 |

A seller can receive a request and refuse it because it is busy. If the wait
then ends with `INSUFFICIENT_WALLET_BALANCE`, the body carries
`gyblos_never_sent: false` and `gyblos_uncharged: true` instead: a seller
received the request, and nothing was charged.

A request with a reasoning level above `off` can get the same
`INSUFFICIENT_WALLET_BALANCE` body with 503 and without `x-should-retry: false`:
a seller that may answer it for free is away for a moment, so the client can
send it again.

A reservation under review stops requests to its own seller only. Other sellers,
free or paid, keep answering, and the reserved amount stays counted against the
key's limit. Automatic selection leaves that seller out while another one
qualifies. A request fixed to that seller, with or without a key, first asks for
its proof; without it, the request is refused before it is sent with 503
`PAID_BUYER_UNRESOLVED_PAYMENT` and `gyblos_never_sent: true`. That refusal
carries no `x-should-retry: false`, because the buyer clears the review by
itself and a later retry can succeed. While a seller has a reservation under
review, the buyer does not probe that seller's pending channel opening for
absence. Explicit recovery (the withdraw command) and channel close still run
that proof on it.

`BUYER_KEY_NEEDS_REVIEW` is for the key ledger itself: when it cannot be saved,
every chat request that reaches execution is refused with it before seller
selection, including a request that does not use a key. A request rejected by
validation or admission first gets its own error instead. The model list and
token count routes are not chat requests and are not refused with
`BUYER_KEY_NEEDS_REVIEW`.

The table gives the HTTP status before the response headers are sent. For a key
review, the buyer sends `x-should-retry: false`. Configure your client to stop
automatic retries while the ledger requires review. For a key review in a
Responses JSON body, the Gyblos code appears in `error.code` for a verified
unsent request or `error.gyblos_code` after possible dispatch.

A seller engine failure before any output does not put the key under review.
When the seller confirms that its channel holds no reservation, the buyer
releases the request and the key reservation. After an engine failure it asks
the same seller again, up to 3 times, after 2, 5 and 15 seconds. Then it returns
503 `PAID_EXECUTION_ENGINE_UNAVAILABLE`. It returns `PAID_EXECUTION_UNSUPPORTED`
when the seller stopped serving what the request asks for. When that
confirmation is not possible, the buyer's bounded automatic check releases a
request it never signed a voucher for. Nothing that could have been charged is
released.

Once streaming starts, the HTTP status stays 200. Chat Completions sends a final
data event with `error.code`. Anthropic Messages sends an `error` event with
`error.code`. Responses sends a `response.failed` event with
`response.error.gyblos_code`.

A refusal for local validation, such as input that does not fit the model's
context, leaves the key usable; it is not an uncertain payment.

## Authority and accounting

Only the operator may create or revoke keys, through `/v1/gyblos/api-keys`. Each
change must send the currently displayed buyer policy in `If-Match`. Delegated
keys and browser-origin requests cannot reach key management.

The limit is in atomic units, bound to the buyer wallet, network and asset.
Revocation stops new work and keeps all recorded consumption and unresolved
reservations. A new key is a separate permission; it does not erase another
key's obligations.

Before preparing a payment, the buyer:

1. Validates the selected model, network, input and tokenizer. The input must
   fit the model context and the request's byte allowance, including JSON
   escapes and space for authorization. Reusable sessions also recheck quote
   freshness, buyer binding, deposit policy and worst-case input budget.
2. Limits the signed quote's ceiling to the smaller of its configured request
   cap and the key's remaining allowance.
3. Durably reserves the verified quote maximum before dispatch, so concurrent
   requests cannot reserve the same allowance. A request that does not fit only
   because of them waits
   ([Questions in line](payment-sessions.md#questions-in-line)).
4. On a known completion, records the verified amount and releases only the
   unused reservation, before it delivers the response.

If one payment becomes uncertain while the buyer is authorizing another request
on the same channel, the buyer releases the second key's reservation when it can
prove that request never entered execution. The first reservation stays in
review and the seller remains paused until reconciliation.

What counts against a key:

| Execution                | Consumes                                                                                                                                                        |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reusable session request | Each verified request approval, once. The session's cumulative approval and deposit are not key usage; the app shows approved usage apart from settled payments |
| Free                     | Zero                                                                                                                                                            |
| Failover proven unsent   | Zero; its reservation is released                                                                                                                               |
| Uncertain paid outcome   | The reservation stays held                                                                                                                                      |
| Forgotten paid outcome   | The reservation's maximum, as approved usage                                                                                                                    |

Buyer policy, price ceilings, wallet and payment-session safeguards still apply.
A key does not allocate wallet funds or replace session collateral. Other
configured free models do not prevent a compatible paid request. Desktop Chat
has its own budget and does not consume a delegated key.

In a concurrent block window the buyer tracks both the channel reservation and
the delegated allowance. A local cancellation before submission must release
only the matching key and execution. After an interrupted execution, require the
seller's recorded release for the same request digest before returning the
unused allowance. If the channel write succeeds and the key write fails, restart
recovery checks both current and legacy channel records and the pool. A
conflicting digest or missing financial evidence requires review. A halt during
a refusal is insufficient proof by itself. See
[request-specific recovery](adr/0097-window-request-recovery.md).

## Persistence and interruption

The buyer saves only a digest of each delegated key and its last four characters
as a display hint, with content-free counters and unresolved request bindings,
in an owner-only permission ledger. Ledgers written by an earlier version still
open; their keys show no hint. The ledger has a single-process lock and durable
writes. It stores no prompts, responses or signed payments. After a restart,
keys keep their limits and usage, and a configured client keeps working with the
same key.

A cancellation proven to precede financial preparation and dispatch releases its
own reservation. An interrupted paid reservation, a failed write or an
inconsistent state fails closed. An unknown reservation blocks requests to its
own seller, from every key and from the operator; requests to other sellers
continue and new keys can be created. Its amount stays counted against the key's
limit. Revocation stays available and does not clear an obligation. After a
restart, a reservation whose question no pool row, journal or closed channel of
its seller holds is released at zero: the buyer records a question before it
sends it. The exception is a journal that already forgot old questions to stay
small ([ADR 0067](adr/0067-keep-a-journal-small.md)). It cannot prove that the
question was free, so the reservation is counted at its maximum, as approved and
not as settled, and requests to that seller continue. The buyer checks the
matching channel for finalized settlement after an interrupted request, at
startup and on the next request. Checks start immediately and again at two and
six seconds, with a ten-second deadline. While an abandoned reservation is still
unproven and its channel has not expired, the buyer runs that full check again,
with the same evidence, one check at a time, until the settlement is visible or
the channel expires. For the first five minutes a check starts 15 seconds after
the previous one ends; after that the wait doubles at each check up to five
minutes, so a settlement that only shows later clears within about five minutes.
Each such check contacts the seller and reads the network like the first one.
When a check proves the charge but the channel itself still shows the request as
uncertain, for example because a close is still in progress, the buyer keeps
reconciling that channel on the same schedule, with the same evidence and locks,
until the channel clears or expires; a reconciliation refused during a close
simply waits for the next check, and the channel stays blocked meanwhile. A
reservation whose channel has no readable expiry gets no follow-up check of its
own, after three consecutive failed reads of the channel pool the buyer stops
these checks until it restarts, and shutdown stops them; the next request, a
manual check or the expiry reconciliation still applies. Each abandoned
reservation can be released or charged its attributable amount when the
settlement matches the private usage records. A settlement using an earlier
recorded voucher can establish a full, partial or zero charge for a request with
a verified execution digest and cumulative spending baseline. Older reservations
without an execution digest require proof of zero charge. Missing or conflicting
proof keeps spending with that seller paused for both Desktop and coding tools.
The buyer operator can request another check from Payments. A status check
cannot fund a replacement or resubmit the original prompt.

An answer that is already paid does not wait for that settlement. The channel's
private record notes a payment just before the key's ledger does, so a buyer
that stops between the two later finds an answer that its seller accepted as
paid. If the request matches the reservation, the key counts the exact amount
signed for it, as approved, and requests to that seller continue, on the same
channel while it is open.

> **Warning:** Never delete the permission ledger or its lock to resume
> spending, and never restore an older copy. Doing so erases recorded
> obligations, and the buyer cannot tell that spending authority was rolled
> back.

Desktop queries the running buyer with an owner-authenticated, policy-bound POST
to `/v1/gyblos/channel-eligibility` carrying the selected listing. It returns a
refusal code and available escrow for that route. The lookup never reserves
funds or dispatches a request. A verified response ceiling above the available
escrow requires replacement authorization. Desktop sends
`gyblos-channel-picker: 1` to check whether a settled seller can be selected
again under uncapped Continue. Without this header the lookup still reports the
used channel as closed. The header grants no authority to open a channel or
spend funds.

Desktop reads the balance it shows with an owner-authenticated, policy-bound GET
to `/v1/gyblos/balance`, which answers `balanceAtomic` (USDC) and `solLamports`
of the paying wallet, each `null` when it could not be read. A delegated key is
refused.

When the user confirms a paid listing, Desktop sends the same
owner-authenticated, policy-bound POST, carrying that listing, to
`/v1/gyblos/prepare-channel`. The buyer answers `202` once the request is valid
and opens that seller's channel in the background, under the same checks and
policy as a question, with no question attached. A failed preparation is
recorded as a diagnostic and leaves the first question to open the channel as
usual.

## Manage keys from the command line

Instead of the desktop app, you can manage keys from the terminal with
`gyblos buyer keys`. These commands talk to the running buyer's HTTP endpoint on
its fixed default port (`http://127.0.0.1:4031`):

```sh
gyblos buyer keys create <name> [--limit <usdc>] [--json]
gyblos buyer keys list [--json]
gyblos buyer keys revoke <id> [--json]
```

- `keys create` creates a delegated key with an optional spending limit in USDC
  (default `0` = free models only). It shows the full key id, the secret and the
  limit. The secret is shown once — save it immediately, it cannot be displayed
  again. If the create response is lost, times out or answers 5xx, the command
  says it could not confirm the creation and tells you to check
  `gyblos buyer keys list` before creating another, because the key may already
  exist. A 4xx reply is definitive and reported as a failure.
- `keys list` shows every key with its name, full id, limit in USDC
  (`Limit: free models only` when the limit is `0`), spent amount and state.
  Copy the full id from this list to revoke a key.
- `keys revoke` revokes a key immediately. If the response is lost, times out or
  answers 5xx, it says it could not confirm the revocation and tells you to
  check `gyblos buyer keys list`, because the key may already be revoked. A 4xx
  reply is definitive and reported as a failure.

Each command takes exact arguments: extra words are refused. `--json` writes one
result document (`{ ok, version, data }` on success,
`{ ok, version, code, message, remediation }` on failure), the same envelope the
other buyer commands use.

The commands read the operator token from `~/.gyblos/buyer/api-token`
(read-only; never creates one) and fetch the current policy ID from the buyer's
status endpoint for the `If-Match` header. The buyer must be running
(`gyblos buyer start`). All HTTP responses are validated against the protocol
schema (`parseBuyerApiKeysReply`, `parseBuyerApiPolicy`) before display, and
requests use `redirect: "error"` to prevent redirect-based attacks.

`gyblos buyer quickstart` shows the wallet address, its Solana network, the
wallet's USDC balance and the USDC held in payment channels in any state that
still holds money (opening, in use, open, recharging, expiring, returning; an
amount in doubt shows as `unknown`). With no USDC anywhere it prints funding
instructions and names missing setup (`gyblos buyer max`, `gyblos buyer auto`).
It always lists the steps that sign in, start the buyer, create a key, save it
and connect a tool, and exits 0 — free answers need no money. In `--json` a
channel amount that is not known is `null`, not `"0"`.
`gyblos buyer wallet address` prints the wallet's public address and Solana
network after verifying it matches the buyer role.
