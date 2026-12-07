# Buyer API keys

A buyer API key lets a client such as a coding agent use your local buyer with a
lifetime spending limit. Two credentials are involved:

- The **operator token** is the local buyer's private credential. The desktop
  app keeps it in its main process. Only the operator can create or revoke keys,
  and it must never be given to a tool.
- A **delegated key** (`gyb_...`) is what you give a client. The buyer enforces
  its spending limit itself, independently of the app.

You create and manage keys in the [desktop app](desktop.md), or with
`gyblos buyer keys` for a buyer started from the command line. Keep the owning
buyer running while a client uses a key. Paid requests also need the desktop
wallet unlocked since the app started; until then they fail with
`PAID_BUYER_PAYER_LOCKED` before anything is sent. Keys are bound to the paying
wallet, so the local buyer keeps that wallet once a key has spent (see
[Paying wallet](desktop.md#paying-wallet)).

The endpoint admits up to four active or queued chat requests. A request waiting
for an execution slot keeps its original deadline and cancellation signal, and
acquires its delegated-key operation only when dispatched. After a possible free
send, safe failover can retry a lost connection or a local read timeout before
the first visible output using only signed free quotes. A request that reaches
its deadline waiting for an execution slot returns HTTP 504 with
`gyblos_never_sent: true` and can safely be retried.

## Create a key

1. The app starts its own local buyer. If it is not running, open **Usage &
   payments → Limits → Manage chat budget** and choose **Retry local buyer** or
   **Connect a running buyer**.
2. Open **Connections**.
3. Choose **Create your first API key** or **New API key**, then enter a
   **Name** and a **Limit for this key** in the displayed asset. A limit of `0`
   allows free models only.
4. Choose **Create API key**.
5. Copy the **API key** and the **Base URL** shown for the key.

The app can copy a new key only during the session that created it. A key's
limit has no automatic reset and cannot be raised later; create a new key for
more spending. A buyer holds at most 32 unretired keys. The owner management
command may also carry an optional `expiresAt`, an epoch-milliseconds instant
fixed at creation. The buyer checks it before every new reservation; an expired
key cannot start new work, while a request already reserved before expiry
finishes. Expiry does not erase the key's identity: the buyer still recognizes
the secret so it can return `BUYER_KEY_EXPIRED` rather than a generic
authentication failure, but admits no new reservation. Version-one readers
accept a missing `expiresAt` as an older buyer; the reverse direction is not a
compatibility promise, so rollback or mixed-version operation can fail closed
instead of ignoring newer fields. A revoked key retires once every reservation
bound to it is resolved; retirement moves its limit, usage and token counters
into the ledger's aggregate record, preserves the spending total and frees one
slot. A key with an unresolved reservation never retires. Once retired, the key
no longer exists to owner operations or key holders; its aggregate usage
remains. Legacy private ledgers are format 1 and newly written ledgers are
format 2; format 2 requires a valid aggregate and format 1 must not carry one.
Owner snapshots remain version one and omit the aggregate until it is nonzero.
Once a nonzero aggregate appears, older strict readers can fail closed instead
of ignoring a field they do not understand. A key whose limit is `0` shows
**Free only**. The key field reveals the secret only while the user asks for it
(**Show API key**); hiding it, selecting another key or revoking it clears the
visible value. The secret never enters status replies, saved agent configuration
or chat history, and after a restart the app cannot display it again.

The app's own buyer listens on the fixed loopback port `4033`
(`packages/config/src/hosts.ts`), so its Base URL survives restarts. If the port
is taken, startup fails. Free the port and choose **Retry local buyer** under
**Usage & payments → Limits → Manage chat budget**; the app never picks another
port. A separately running buyer that the user connects explicitly keeps its own
Base URL. Configurations written by versions that used a changing port must be
copied or written again once.

### From a terminal

A buyer started with `gyblos buyer start` listens on loopback port `4031`. While
it is running, the released command manages its keys through the same owner-only
management route:

```sh
gyblos buyer keys create "Coding tools" 25
gyblos buyer keys list
gyblos buyer keys revoke <key id>
```

The create argument after the name is the key's lifetime limit in USDC; `0`
allows free models only. The command reads the operator token from the buyer
home, sends the current policy in `If-Match` and prints a new secret once. It
never prints the operator token. `--json` writes exactly one JSON document to
standard output and uses a nonzero exit code for failure, including when the
buyer or operator token is unavailable. The private operator token itself is not
a delegated key and must not be given to a coding tool.

Clients send the key as a bearer token to the Base URL:

```sh
curl "$BASE_URL/models" -H "Authorization: Bearer $GYBLOS_API_KEY"
```

Replace `BASE_URL` with the Base URL shown in **Connections**, and set
`GYBLOS_API_KEY` to the copied key. A client may send the same key in both
`Authorization: Bearer` and `x-api-key`; sending two different credentials in
one request is rejected.

The key holder can read only its own usage and binding with `GET /v1/key`:

```sh
curl "$BASE_URL/key" -H "Authorization: Bearer $GYBLOS_API_KEY"
```

The answer has `cache-control: no-store` and contains the key's `name`,
`limitAtomic`, `spentAtomic`, `reservedAtomic`, `remainingAtomic`, optional
`expiresAt`, `network`, `mint` and `paused` fields. It exposes no other key,
payer address, deposit, channel state or session total. The owner credential
cannot use this route; owners use the key snapshot instead.

The supported interfaces are OpenAI Chat Completions, OpenAI Responses and
Anthropic Messages, including text history and streaming. Tool requests need a
compatible seller and execution policy. The buyer rejects unsupported options
before it sends the prompt. Listing models needs the key but does not consume
its limit.

## Connect a coding agent

1. In **Connections**, open **Details** for an active key.
2. Choose **Connect a tool**.
3. Pick the **Tool**: OpenCode, pi, Codex CLI or Claude Code.
4. Review the generated configuration, then choose **Write configuration**, or
   copy it.
5. Choose **Copy API key** and set `GYBLOS_API_KEY` in the shell that starts the
   agent.

The app reads `GET /v1/models` from the same local buyer and configures every
model it serves, with its output limit. That list is the buyer's configured
routes, not every model on the network. An empty, invalid or unavailable list
stops setup; no model is invented.

What the generated configuration does:

- It references `GYBLOS_API_KEY` and never contains the key itself.
- OpenCode's automatic conversation titles are disabled in the generated
  configuration; otherwise every new session would make an extra charged
  request. Other OpenCode agent settings are preserved.
- Claude Code's copied environment unsets `ANTHROPIC_API_KEY` in that shell, so
  an Anthropic credential already present cannot conflict with the Gyblos bearer
  token, and uses the smallest served context size so compaction starts in time
  for every configured model.
- Preview and copy use the same generators as `pnpm buyer:agent`. Codex uses the
  Responses interface with HTTP and stream retries off.
- **Write configuration** uses the CLI's atomic writer. It preserves other
  settings, keeps the first `.before-gyblos` backup, creates new files as
  private, and keeps an existing symlink as a link.
- Codex gets its provider in `config.toml` plus one managed profile file per
  model beside it; the preview names those files.
- Claude Code is configured through shell environment variables, so its
  configuration is copy-only.
- Each model keeps the context size the authenticated buyer reports. Without
  one, the configuration falls back to 8,192 context tokens and at most 4,096
  output tokens, or the buyer's lower output limit
  (`packages/node/src/agent-setup-constants.ts`). Codex profiles carry this
  limit so compaction starts earlier. The fallback is not a verified seller
  capacity: the buyer lowers `max_tokens` to fit the chosen seller, and a
  conversation that does not fit gets a full-context error
  (`context_length_exceeded`, or `prompt is too long` in the Anthropic format)
  so the tool compacts it ([running-a-node.md](running-a-node.md)).

No extra inference server starts. Switching models uses the same buyer, key and
limits.

## Automatic seller selection from a checkout

The desktop app sets Auto in **Usage & payments → Limits → Manage chat budget**.
From a checkout, `pnpm buyer:auto` sets the same buyer policy. Use the same
`GYBLOS_HOME` as the buyer that serves your coding tool, give the maximum input
and output prices in USDC per million tokens, then restart the buyer:

```sh
pnpm buyer:auto 0.052 0.208
```

The buyer needs open discovery with no pinned or configured seller, a channel
policy and a positive per-response limit. Under the default single-channel
policy, an owner request can switch sellers under this policy within the
remaining deposit authority. With single-channel renewal enabled by the owner, a
delegated request can replace an exhausted healthy channel with the same seller,
subject to the operator's total and per-deposit limits and the key's remaining
allowance. Other replacements require owner review. `pnpm buyer:auto off`
returns Auto to free offers only; restart the buyer afterwards.

## Errors a client sees

| Code                          | HTTP                                                        | Meaning                                                                                                                                                                                                                                         |
| ----------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BUYER_KEY_LIMIT_REACHED`     | 400                                                         | The key's remaining limit cannot cover this request; nothing was sent                                                                                                                                                                           |
| `INSUFFICIENT_WALLET_BALANCE` | 402                                                         | The wallet cannot fund the channel deposit; nothing was sent or signed. The body carries `required_atomic`, `balance_atomic`, `network`, `mint`, `deposit_address` (public address) and `gyblos_never_sent: true`, with `x-should-retry: false` |
| `BUYER_KEY_REVOKED`           | 403                                                         | The key was revoked; nothing was sent                                                                                                                                                                                                           |
| `BUYER_KEY_EXPIRED`           | 403                                                         | The key reached its fixed expiry; nothing was sent                                                                                                                                                                                              |
| `BUYER_KEY_NEEDS_REVIEW`      | 503 (Chat Completions, Anthropic Messages), 400 (Responses) | The key ledger requires review before accepting new requests.                                                                                                                                                                                   |

The table gives the HTTP status before the response headers are sent. For a key
review, the buyer sends `x-should-retry: false`. Configure your client to stop
automatic retries while the ledger requires review. For a key review in a
Responses JSON body, the Gyblos code appears in `error.code` for a verified
unsent request or `error.gyblos_code` after possible dispatch.

A seller engine failure before any output does not put the key under review.
When the seller confirms that its channel holds no reservation, the buyer
releases the request and the key reservation and returns 503
`PAID_EXECUTION_ENGINE_UNAVAILABLE`. When that confirmation is not possible, the
buyer's bounded automatic check releases a request it never signed a voucher
for, and **Connect agents → Review payments** in Desktop runs the same check.
Nothing that could have been charged is released.

Once streaming starts, the HTTP status stays 200. Chat Completions sends a final
data event with `error.code`. Anthropic Messages sends an `error` event with
`error.code`. Responses sends a `response.failed` event with
`response.error.gyblos_code`.

A refusal for local validation, such as input that does not fit the model's
context, leaves the key usable; it is not an uncertain payment.

## Authority and accounting

Only the operator may create or revoke keys, through `/v1/gyblos/api-keys`. Each
change must send the currently displayed buyer policy in `If-Match`. Delegated
keys and browser-origin requests cannot reach key management. Owner snapshots
carry each key's `digestPrefix`: the first twelve lowercase hexadecimal
characters of the key's SHA-256 digest. The prefix lets the owner correlate a
named key with content-free portal evidence; the snapshot never carries the
secret or full digest. Snapshots also carry the optional `tokensIn` and
`tokensOut` counters a key accumulated from completed requests. A key created
before the counters existed reports an unknown count, shown as `—`, until its
first completed request. Version-one readers accept a missing prefix as an older
buyer; the reverse direction is not a compatibility promise, so mixed-version or
rollback operation can fail closed instead of ignoring newer fields.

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
   requests cannot reserve the same allowance.
4. On a known completion, records the verified amount and releases only the
   unused reservation, before it delivers the response.

What counts against a key:

| Execution                | Consumes                                                                                                                                                        |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reusable session request | Each verified request approval, once. The session's cumulative approval and deposit are not key usage; the app shows approved usage apart from settled payments |
| Free                     | Zero                                                                                                                                                            |
| Failover proven unsent   | Zero; its reservation is released                                                                                                                               |
| Uncertain paid outcome   | The reservation stays held                                                                                                                                      |

Buyer policy, price ceilings, wallet and payment-session safeguards still apply.
A key does not allocate wallet funds or replace session collateral. Other
configured free models do not prevent a compatible paid request. Desktop Chat
has its own budget and does not consume a delegated key.

## Persistence and interruption

The buyer saves only a digest of each delegated key, with content-free counters
and unresolved request bindings, in an owner-only permission ledger. The ledger
has a single-process lock and durable writes. It stores no prompts, responses or
signed payments. After a restart, keys keep their limits and usage, and a
configured client keeps working with the same key.

A cancellation proven to precede financial preparation and dispatch releases its
own reservation. An interrupted paid reservation, a failed write or an
inconsistent state fails closed. Unknown reservations also block operator
inference and the creation of new keys. Revocation stays available and does not
clear an obligation. The buyer checks the matching channel for finalized
settlement after an interrupted request, at startup and on the next request.
Checks start immediately and again at two and six seconds, with a ten-second
deadline. Each abandoned reservation can be released or charged its attributable
amount when the settlement matches the private usage records. A settlement using
an earlier recorded voucher can establish a full, partial or zero charge for a
request with a verified execution digest and cumulative spending baseline. Older
reservations without an execution digest require proof of zero charge. Missing
or conflicting proof keeps spending paused for both Desktop and coding tools.
The buyer operator can request another check from Payments. A status check
cannot fund a replacement or resubmit the original prompt.

> **Warning:** Never delete the permission ledger or its lock to resume
> spending, and never restore an older copy. Doing so erases recorded
> obligations, and the buyer cannot tell that spending authority was rolled
> back.

Desktop queries the running buyer with an owner-authenticated, policy-bound POST
to `/v1/gyblos/channel-eligibility` carrying the selected listing. It returns a
refusal code and available escrow for that route. The lookup never reserves
funds or dispatches a request. A verified response ceiling above the available
escrow requires replacement authorization.

The buyer also enforces delegated-key limits through a public HTTPS portal. The
[deployment guide](buyer-portal-caddy.md#verify-and-recover) includes the
endpoint check and the privacy notice that accompanies a key.
