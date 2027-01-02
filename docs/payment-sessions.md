# Payment sessions

A payment session lets a buyer deposit once and pay one seller for many answers.
The buyer approves each answer's usage with a cumulative signature, and the
seller settles the channel once, when the session closes. Sessions use the x402
`batch-settlement` scheme on the official payment-channels program, on devnet
and, in the mainnet launch, on mainnet. Each payment channel opens with 1 USDC.
For safety, 1 USDC is also the maximum for now; the buyer can lower it to 0.01
USDC. Choosing a higher amount is planned.

The optional [managed gateway](managed-merchant.md) also uses payment sessions.
Its HTTPS buyer can bind concurrent requests to one ordered batch approval with
separate customer receipts. The buyer and seller processes own the payment
channel. The Worker handles the customer credit ledger.

Guided setup uses a payment session for priced offers. This page also owns how
the buyer chooses between free and paid execution and what it does when a seller
is busy ([Buyer routing](#buyer-routing)).

## Prerequisites

- The seller and the buyer run the same Gyblos release. Older and newer peers
  are not mixed (see [Upgrading and downgrading](#upgrading-and-downgrading)).
- Windows checks the payment directory and journal ACLs before reuse.
- The seller serves a priced offer and has a funded fee payer. A pinned
  tokenizer is not required: other offers bill provider-declared usage within
  buyer-enforced bounds
  ([Get paid](https://docs.gyblos.com/en/sellers/get-paid)).
- The buyer holds USDC for the deposit on the payment network.

See [cache reads](#cache-reads) for the signed price, count and rounding rules.
A seller can set a [minimum margin](configuration.md#cost) before accepting a
coupon. The upstream provider's write cost belongs to the seller. The buyer pays
only the signed rates. The
[local comparison](gateway-free-acceptance.md#cache-read-pricing) checks both
zero-price and priced reads.

## Seller setup

1. Optionally set the session capacity in the seller's `config.toml`. The
   default is 16 and the range is 1–16:

   ```toml
   [limits]
   max_sessions = 16
   ```

2. Start the seller normally. A priced seller advertises session channels.

<a id="seller-capacity-and-separate-buyer-sessions"></a>

### Capacity

`max_sessions` counts unfinished financial sessions: active, disconnected,
opening, uncertain or closing. It does not change connection quotas or how many
requests the seller answers at once (`max_concurrent_requests`). A finished
answer or a disconnected buyer does not free a slot. Only a proved closure, or a
proved never-created opening, frees one. When every slot is taken and a new
buyer arrives, the seller closes the channel that has been quiet longest, if it
has had no use for 10 minutes ([What closes a channel](#what-closes-a-channel)).
A closure counts also when the chain no longer shows its refund. An opening that
ends before the seller stores its deposit holds no slot, also after a restart.
Lowering the limit keeps existing obligations and their recovery, and refuses
new sessions.

Each buyer has its own private child journal under the seller's payment
directory. An admission index reserves the slot before any deposit is submitted.
A missing indexed journal, a corrupt record or an unindexed unfinished payment
blocks admission.

The active index holds up to 64 buyer records. A fully settled channel with no
outstanding recovery leaves this index. Its private journal stays at its
original path for later inspection and retries. Never remove a journal or lock
to make room for another buyer.

## Buyer setup

### Explicit startup policy

New desktop and guided buyer profiles include a lifetime of 23 hours 50 minutes
(`lifetime_ms = 85800000`): the 24-hour seller limit less a 10-minute margin for
clock differences. A desktop profile that still holds the one-hour setup value
(`lifetime_ms = 3600000`) moves to this default when the desktop app starts; a
command-line profile keeps the value it holds. Each payment channel opens with 1
USDC. For safety, 1 USDC is also the maximum for now; the buyer can lower it to
0.01 USDC. Choosing a higher amount is planned. If the wallet holds less than
the deposit, the channel opens with the USDC the wallet has available when that
is at least 0.01 USDC and covers the answer's maximum. When it does not, and
`when_exhausted` is `continue` with `automatic` on, the buyer first closes idle
channels to free their deposit (see Multiple sellers), but only if the wallet
balance plus their estimated refunds reach the opening floor, and then opens
with what the wallet has. Otherwise nothing is sent. The initial request ceiling
remains zero. For an existing profile with a positive request ceiling, add the
following `[channels]` table to `buyer/config.toml`, alongside `[request]` and
`[[sellers]]`. Keep the existing price limits and private journals. Startup
refuses paid settings until this table is present. When configuring a channel,
set `deposit_usdc` to at least 0.01 USDC; the buyer checks this at startup. An
older profile with a zero ceiling can still serve free requests.

```toml
[channels]
deposit_usdc = "1"
lifetime_ms = 85800000
withdraw_delay_seconds = 900
```

| Key                      | Meaning                                                                                                 | Allowed values                                                                                                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deposit_usdc`           | Deposit for each seller channel, as a decimal USDC string                                               | New channels: `"0.01"` to `"1"` (0.01 to 1 USDC)                                                                                                                        |
| `lifetime_ms`            | How long the seller serves the session                                                                  | 5 minutes to 24 hours                                                                                                                                                   |
| `max_channels`           | Most seller channels open at once                                                                       | 1 to 16; 5 when omitted                                                                                                                                                 |
| `withdraw_delay_seconds` | Grace for the seller to claim after a buyer-forced close                                                | 900 to 3600; 900 when omitted                                                                                                                                           |
| `automatic`              | Open (or replace) a channel automatically for a chosen paid seller                                      | `true` when omitted; `false` requires the explicit consent path                                                                                                         |
| `when_exhausted`         | What happens when the open channel can't cover the next request                                         | Omitted means `"continue"` with no continue limit (your wallet balance is the limit); explicit values are `"continue"` with `continue_budget_usdc`, `"ask"` or `"stop"` |
| `continue_budget_usdc`   | Optional limit on the live amount: the [committed amount](#multiple-sellers) plus the next full deposit | Applies only with `"continue"`: a positive decimal USDC string of at least `deposit_usdc`. With `"ask"` or `"stop"` it is the kept limit and has no effect              |

Before any deposit, the buyer compares the wallet's token balance with the
deposit about to be made. When the wallet is still short after any idle channels
are closed, nothing is sent to the seller and no deposit transaction is built or
signed; the request fails with HTTP 402 `INSUFFICIENT_WALLET_BALANCE`,
`x-should-retry: false`, `gyblos_never_sent: true`, and a structured body
carrying `required_atomic`, `balance_atomic`, `network`, `mint` and
`deposit_address` (the buyer wallet's public address). A request chosen for a
reasoning level can get the same body as a retryable 503 instead, while a seller
that may answer it for free is away for a moment. With `automatic` on (the
default) and enough balance, the same request opens the channel with no extra
prompt. With `automatic = false`, nothing opens automatically: the request fails
with the explicit `PAYMENT_SESSION_REPLACEMENT_REQUIRED` "channel needed"
refusal and the existing consent path applies, unless another seller can take
the request (see Multiple sellers). In `gyblos buyer chat` the wallet-short
refusal is printed with the deposit address (`Deposit USDC to: …`) and the chat
exits with code 3; with `--json` the turn is one failure document whose
`detail.code` is `INSUFFICIENT_WALLET_BALANCE` and whose `detail` carries the
same fields, and a never-sent turn is never reported as possibly sent.

`request.max_usdc` still limits each question, and a question can't exceed the
session's remaining unreserved funds. The protocol fee comes from `PROTOCOL_FEE`
and the treasury from `gyblosFeeTreasury(network)` in `@gyblos/config/chain`;
the seller can't change them, and a network without a fee treasury is refused.

Start the chat:

```sh
pnpm buyer:chat
```

`gyblos buyer chat` also accepts `--seller <nodeId>` (pin this run to one
seller; an unknown NodeId is refused before anything is sent),
`--no-auto-channel` (same as `automatic = false`) and `--json` (one result
document per turn). With sellers in `config.toml`, the NodeId must be one of
them. With none, it can be any seller the index lists; to pay one, set price
limits with `gyblos buyer auto` too. `start` and `free` accept `--seller` and
`--no-auto-channel` too. `start --seller <nodeId> --prepare` opens that seller's
channel before the first question
([ADR 0017](adr/0017-prepare-paid-channel-on-selection.md)); it deposits nothing
when the seller does not serve the model within the price limits, when one input
and one output token cost more than the maximum per answer, or when a question
would be refused because the price changed. `chat` and `start` also accept
`--accept-price-change`, which accepts a seller's higher price for a model and
replaces the confirmed price, but only after the paid question is sent.

The CLI applies one of the following policies for the current process. The
existing behavior stays in effect when neither new option is given.

- `--auto-price-ceilings` authorizes paid Auto to use the configured input and
  output limits for each model request. Set those limits with
  `gyblos buyer auto <input> <output>` before starting. This option does not
  enable Auto or change the spending limit. While active, Auto can skip an
  over-limit seller before sending. It does not read or replace a fixed seller's
  confirmed price. A quote above either ceiling cannot be sent.
- `--seller <nodeId> --price-tolerance 5` allows at most 5% above **each**
  stored rate for that seller and model. The comparison uses exact integer
  amounts. An accepted increase leaves the stored rates unchanged. No positive
  rate fits a zero baseline. The first purchase still requires the usual checks
  before any tolerance can apply.
- The options are mutually exclusive and neither combines with
  `--accept-price-change`. After a funded quote expires the replacement must
  stay within both the authorized rates and any tighter fallback limits. It
  cannot raise the question maximum. The existing rules for uncertain payments
  and the desktop app still apply.

By default, every paid question is checked against that confirmed price: the
first one records the index price, or with `--accept-price-change` the price its
quote gives. `start --prepare` makes the same check and records the index price
too, before any question, unless accept is set. On the automatic route a first
question is refused as `PAYMENT_SESSION_UNVERIFIED` unless accept is set when
the index read stopped before its last page, even if the seller's row is in the
part that was read, or when no discovery index is configured. A seller with no
index entry records its quote's price, or the price it lists if a promo code
lowered that quote, only when the whole index was read. A higher live price is
refused as `PAYMENT_SESSION_PRICE_CHANGED` before anything is sent. A lower one
is paid and reported on stderr once the question is sent, and writes nothing. A
quote with both prices at zero is not checked. While no confirmed price exists,
a seller whose index rows for the model disagree with each other (variant,
quantization, context length or price), or with the variant, quantization or
context length it quotes, is refused as `PAYMENT_SESSION_UNVERIFIED`. With
`--seller`, a seller the index does not list is refused the same way unless
`--accept-price-change` is set; the refusal names both ways out.

Limits of the confirmed-price store:

- The price is kept per seller and model, not per variant or quantization: once
  one exists, every variant of that model is checked against it.
- A store that cannot be read, or that has no room for another seller, refuses
  the paid question as `PAYMENT_SESSION_UNVERIFIED` before anything is sent. A
  buyer keeps at most 256 confirmed prices; no command removes them, and
  `--accept-price-change` does not get past the limit.
- The buyer rereads the stored price for the same seller and model after
  checking the channel and before sending a paid question. If a concurrent
  update changed any confirmed rate, the buyer returns
  `PAYMENT_SESSION_PRICE_CHANGED` without sending. A missing previously stored
  price or failed read returns `PAYMENT_SESSION_UNVERIFIED`. A change after that
  read remains possible because the buyer releases the configuration lock before
  network calls.
- A first price without `--accept-price-change` is written before the question
  is sent, and an accepted rise is written only after it is sent. Each write
  names the row it replaces (none for a first price), and the store refuses it
  when that row has changed since the question read it. Before a question is
  sent, that refusal is `PAYMENT_SESSION_UNVERIFIED` and nothing is sent; after
  a question is sent, an accepted rise that loses the race is not recorded and
  the stored price stays. The router writes no first price for a candidate it
  skips as unaffordable.
- With `--accept-price-change`, an accepted rise prints no line on stderr, and
  it replaces both stored prices with the current quote, so one price can go
  down with it. A price drop is reported once per question for as long as the
  stored price stays above the live one. When a promo code lowered the price,
  the line names the code instead, and a code the seller refused is reported
  with the listed price that was paid. A first question whose index price is
  above the live quote reports the drop and records the live price.
- The desktop app's Auto route follows the automatic-route rules, but it has no
  accept option and no drop notice: a rise is refused as
  `PAYMENT_SESSION_PRICE_CHANGED`, and a lower price is paid without a line.
- The desktop app writes the seller you pick to the same store without waiting
  for its live check. That write replaces any stored price for the seller and
  model without a comparison, and it is not covered by the first-question rule.
  A confirmed rate above the seller's live price becomes the ceiling the command
  line checks against, so a rise up to that rate is not refused. A requote that
  finds a higher price under `--accept-price-change` is refused by the existing
  requote rule, not by this store.
- A complete read of the index proves only that the pages were read. An index
  that omits a seller's row is not detected, so a first price taken from a
  complete read is only as reliable as the index that served it.
- A write that fails after the question is sent does not change that answer, so
  the price is not recorded until a later question records it.
- The first question's price is written before the question is sent when
  `--accept-price-change` is not set, so a question that then fails can still
  leave its price recorded.

The header shows the session limits, similar to the following:

```text
Session deposit limit: 1 USDC
Maximum per question: 0.01 USDC
Type /settle to close all seller channels, or /exit to leave settlement to the seller.
```

After each answer the chat prints the **approved** usage, for example
`Approved this question: 0.000042 USDC; cumulative: 0.000042 of 1 USDC; settlement pending.`
An approval is a signed voucher, not a finalized on-chain charge. For the known
devnet and mainnet USDC mints the chat shows exact USDC amounts (up to six
decimals, trailing zeros dropped); for any other mint it shows atomic units (the
wallet shortfall message still names USDC). The per-answer `--json` documents
keep the integer atomic values. The header, the `/settle` line and the line
printed when the chat closes are text in both modes.

- `/settle` asks the seller to close and prints the charge and refund only from
  finalized chain evidence. If the channel is already closed, it reads that
  evidence without the seller. Missing proof stays pending. When a request is
  still in doubt and no channel is closing, it says that the settlement could
  not be verified. If that channel already charged something, an API key without
  a continue limit then waits for the owner.
- `/exit` closes the local connection. The seller's worker keeps the channel and
  settles it later.
- `/new` clears the conversation only. It sends nothing, closes no channel and
  changes no spending authority.

A free signed quote still runs on the free path and builds no payment backend,
even when a session policy is present.

### Renewal and spending authority

With one seller, the buyer can open a replacement channel when the old one is
closed, expired or can't reserve the next quote. It first verifies the new quote
and checks that the remaining authority can fund the minimum deposit before
closing the old channel. It then verifies the final charge and refund. Missing
or uncertain proof blocks replacement. Replacement never replays a failed
inference or changes the seller or payment roles.

A seller answers a close when its transaction is confirmed, which can be before
it is final. The buyer marks the channel as closing and keeps reading the chain
until the settlement is final; a failed read does not end the wait. After a
close that the seller answered, the wait is at most `maxOpeningConfirmMs`.

The next quote reserves the most that question can cost: its input plus up to
32,768 output tokens, at the seller's listing prices, never above the configured
maximum. When the provider reports the usage, the input is estimated from the
text, with a margin, instead of counting every byte as a token. An answer longer
than 4,096 tokens is shortened, down to 4,096, before it needs a new deposit or
passes the maximum, and before the input plus the answer pass the model's
context. A channel answers one question at a time, so a question that waited its
turn gets a new quote for what the channel still holds when the first one no
longer fits; the channel is replaced, a new one is asked about, or the question
is refused only when 4,096 tokens do not fit either. On an API key with a limit,
a long answer also leaves 4,096 tokens for each of the other questions that run
at once. Reasoning counts within those output tokens. A request whose input
cannot be counted in time reserves the configured maximum. While a pinned
tokenizer loads for the first time, the answer waits for it, up to a fixed
limit. A channel whose remaining deposit covers the reserve serves the question
without a new deposit; otherwise the `when_exhausted` rules below apply. The
desktop picker checks the smallest such amount (one input token and the
configured output, capped at 4096) at the chosen seller's listing prices, or at
the saved ceilings when no listing is known.

### Long conversations

A paid question may carry up to 1 MiB of conversation and tools. Above 256 KiB,
the buyer says so in its quote request with `longInput: true`. A seller of an
earlier release refuses that request before anything is paid. The buyer goes to
another seller, does not count a failure of the first one, and does not ask it
again for a long conversation for ten minutes. If no seller can carry it, the
client gets the full-context error, so a coding agent compacts the conversation.
A seller that can carry it but is busy gives the busy error instead.

Free sellers and welcome credit keep the 256 KiB limit.

`context_length` in `GET /v1/models` is never more than a request can carry,
counting five bytes per token: at most 209,715 tokens for a model that only paid
sellers offer, and 52,428 for one that a free seller also offers.

Every step of an agent sends the whole conversation again and pays its input
again. A long conversation therefore spends a deposit in fewer steps.

### Long answers

An answer of more than 4,096 tokens needs a seller that accepts it. The buyer
says so in its quote request with `longAnswer: true`. A seller of an earlier
release refuses that request before anything is paid, and the buyer asks the
same seller again for 4,096 tokens. That refusal does not count as a failure of
the seller, and the buyer remembers it for ten minutes, so it is not repeated on
every question. A catalog does not say which release a seller runs, so the
memory ends by time.

A tool call that the engine cuts at the answer limit, or whose arguments pass 64
KiB, reaches the client as an answer cut by length. The buyer pays the input and
the text it received, never the arguments it did not. On a declared offer that
text costs its share of the provider's count. That share is an estimate: the
text and the call that did not arrive are weighed by kind of text, with the
count the buyer uses to check a declared bill, and the text never costs more
than the likely count for a text of its kind. An answer still being written when
the time of its request ends is delivered as cut by length too, and pays what
arrived. If nothing arrived, nothing is charged.

`request.max_tokens = 4096`, the value earlier releases wrote in the buyer
settings, counts as the default: on the paid path the endpoint then takes
answers of up to 32,768 tokens. The limit of money per answer still decides: no
answer costs more than it.

`when_exhausted` has three modes. An omitted key means `"continue"` with a 5
USDC continuation limit; reading the file applies that default in memory without
rewriting the file or replacing values the owner set. New profiles write the
mode and default explicitly. Every mode applies to each seller channel in the
pool.

- `"continue"` stores `continue_budget_usdc`. The amount limits the live amount,
  not lifetime spending: the [committed amount](#multiple-sellers) of every live
  channel across sellers plus the full deposit of the next one. A channel closed
  with its refund credited stops counting, so earlier charges never use up the
  limit. Every replacement of a channel that has not ended uses the full
  `deposit_usdc`; the limit must cover at least one deposit. Chat and all
  delegated keys share the limit across restarts. Continuation is automatic
  within that limit. When it happens, the turn result carries non-blocking
  continuation metadata with the replacement deposit and seller; the terminal
  chat prints it after the answer. If the request that renewed the channel gets
  no answer, for example because its quote expired while the replacement opened,
  the next paid answer on that channel carries the metadata instead, even if
  another client that shares the channel asked for it. Restarting the buyer
  drops it. A replacement that doesn't fit is refused with
  `PAYMENT_SESSION_LIMIT` before any close, deposit or journal change; the
  deposit is never reduced to fit. A channel that already ended, because it
  expired or reached its number of requests, is closed first even when the limit
  does not allow another deposit, and the new channel can open with what the
  wallet has, like a first one. With `automatic = false`, a continuation needs
  the same explicit authorization as `"ask"`. Before it replaces a channel that
  is still open, the buyer [recharges it](#recharging-an-open-channel) when it
  can. An owner-approved switch to another seller is not a continuation: it
  skips the same-seller checks and needs no replacement confirmation, but its
  deposit counts against this limit.
- `"ask"` stores no budget or channel identifier. A replacement stops before a
  deposit with `PAYMENT_SESSION_REPLACEMENT_REQUIRED`, a typed content-free
  refusal suitable for an owner confirmation. One explicit owner confirmation
  can fund exactly one replacement deposit; delegated API-key callers can't
  confirm. A replacement that was prepared but not yet funded needs the same
  authorization before a later request funds it. An uncertain payment still
  blocks its seller.
- `"stop"` stores no channel. Every client uses only channels that are still
  open; a seller without one, or whose channel runs out, settles, expires or
  can't be verified, refuses requests before any deposit or dispatch. The
  command-line buyer refuses to start from a `config.toml` that still names
  `channel_id`, with a message to remove it. Any buyer settings command
  (`gyblos buyer when-exhausted`, `max-channels`, `auto` or `code`) rewrites the
  file without it, and the desktop app removes it by itself each time it starts
  the buyer.

Changing away from continuation never silently pins an open channel. `"ask"`
contains no hidden channel restriction, and `"stop"` is written only by an
explicit owner command.

A channel ends because its deposit is spent or its time ends. Its number of
questions is not a limit in practice: it takes 65,536 (`maxChannelRequests`),
and the journal of each side stays within its 512 KiB bound because it folds old
questions ([ADR 0067](adr/0067-keep-a-journal-small.md)). It keeps the newest
questions whole, one row of 9 bytes with the charge of each older paid question,
up to 4,096 rows, and the two newest closed channels when it needs room. From
the channels before those it keeps only what they charged and which answers were
cut. In an open channel, a question that is not finished is always kept whole. A
channel that was opened and has no settlement is never removed. An opening that
the chain proved absent is removed only when a renewal needs its room and the
chain says again that the channel does not exist. When a journal has already
forgotten the question that somebody asks about, the answer is "not known",
never zero. An older seller still ends a channel after 128 questions, and the
next question then opens a new one.

A renewal is refused only when folding cannot make room: the journal holds 32
closed generations that must stay, or the bound leaves less than 192 KiB for one
worst-case generation, after 4 KiB for each unsettled retired generation. Before
the buyer closes an open channel to renew it, that channel's own settlement
counts 4 KiB more, so the buyer refuses the renewal before it closes the
channel. The buyer therefore refuses a renewal that the closed journal would
still admit, but only inside that 4 KiB band. That refusal comes before any
replacement channel is opened or paid. The buyer's usual reconciliation, which
runs first, can still record what the chain and the seller already confirmed. A
seller on beta.18 or earlier refuses a renewal past 16 generations before it
takes a deposit. Those releases also refuse a journal with more than 16 closed
generations, so going back to beta.18 or earlier is not supported once a journal
holds more than 16. Releases before beta.11 cannot read any renewed journal.

A channel closed with its refund credited, for example after `/settle` or after
an expired channel was returned, doesn't end the seller. Under `"continue"` the
next request to that seller opens a new channel in the same seller journal,
within the continue limit and `max_channels`. Under `"ask"` it needs the same
explicit confirmation as a replacement, and under `"stop"` the request is
refused with `PAYMENT_SESSION_CLOSED` before any deposit. The single-slot
channel from before the pool, which beta.17 and earlier use by default, follows
the same rule, also after its row left the catalog. The new channel opens in its
same file, and the closed one stays there as history, like any earlier channel.

The question does not have to come after the close is final. When the channel of
the chosen seller has expired, is closing or is full, and it holds no open
request, no uncertain payment and no pending opening, the buyer finishes that
close first. It reads the settlement; if there is none, it asks the seller to
close and waits up to 20 seconds (`operationMs`) for its answer. With or without
that answer, it then looks for the final settlement on chain for up to
`closedConfirmMs`. After that it asks the seller for a new quote and opens the
new channel, so the first question after an expiry is answered. The new channel
never opens before that final settlement: a seller accepts one channel per
buyer, and the journal archives a channel only with its settlement. If the close
cannot be proved, the question is refused with `PAYMENT_SESSION_CLOSED` and
`gyblos_never_sent: true`, and an unpinned request can move to another seller. A
channel that was closed below the total the buyer signed is not replaced this
way. The single-slot channel is not finished by a question either: the buyer
closes it in the background once it expires, and the first question after its
refund is recorded opens the new channel.

A seller can end the channel before the buyer does, because it counts fewer
requests per channel or is already closing it. When it refuses a question with
`PAYMENT_SESSION_LIMIT` or `PAYMENT_SESSION_CLOSED` before any text, the buyer
closes the channel in the same way. If the final settlement charges exactly what
the buyer had signed before that question, the question was not charged: the
buyer asks for a new quote, opens the new channel and sends it there. Otherwise
the refusal is returned and the question is not sent again. A channel that was
never charged is not replaced this way. A close that becomes final while a
question is still being prepared is handled in the same way.
[ADR 0063](adr/0063-replace-a-full-channel.md) has the reasons.

An API key follows the same rules under `"continue"`, with or without a continue
limit and within its own limit: it can replace a channel that is spent, full or
expired, or that its seller closed. The exception is a channel that the owner
closed by hand, with **Close**, `gyblos buyer channels close`, `/settle` or a
withdrawal. Without a continue limit the key is then refused with
`PAYMENT_SESSION_CLOSED` until the owner asks that seller a question, unless the
channel was never charged. The buyer writes the owner's request in the channel
journal before it asks the seller to close, so the rule also holds after a
restart; a later question answered on the same channel removes it
([ADR 0064](adr/0064-keys-replace-a-channel-the-owner-did-not-close.md)). The
rule holds while that seller has a row in the catalog. When the 16 rows are
taken and the buyer frees that one for another seller, a key can open a new
channel with the first seller without waiting for the owner.

When the owner selects the same seller in Desktop while **Close** is still
running, the selection alone schedules no new deposit. A new question tracks
that seller's close even while reading the profile, then waits for its result
before requesting a fresh quote. If the question starts first, the buyer rejects
a competing close for that seller with `PAYMENT_SESSION_BUSY`. A failed close,
missing refund amount or lost refund stops the waiting question before it is
sent. Cancelling the question leaves the close and other waiters alone. This
wait neither blocks a different seller nor authorizes a delegated key to replace
a channel. Normal identity, price and deposit checks still apply.

In Desktop, **Settings → Payment channels → When a channel runs out** stores one
of the three modes, and **Continue limit** sets the continuation total; a change
waits for an idle managed buyer and is refused while a paid Chat budget is
active. **Billing → Limits** shows the choice read-only. A Desktop turn's
opening intent is not a replacement confirmation. Under `"ask"`, the refused
turn offers **Open a channel**; its dialog is the explicit confirmation: the
resent question carries `gyblos_replacement_confirmed: true` beside its armed
opening intent, and the buyer honors it only for the seller of the stored
channel, from Desktop itself and never from a delegated API key. The command
line has no confirmation step, so there `"ask"` refuses every same-seller
replacement until the owner stores `"continue"`.

If a streamed reply ends after a signed output block, the buyer keeps the
partial delivery. With automatic continuation enabled, it asks the seller to
close the channel after an acknowledged nonterminal block if the stream fails.
It verifies the final charge and refund independently. On a newly funded
channel, the buyer waits for evidence of the original deposit before sending
inference. Replaying the interrupted user conversation cannot authorize another
execution on a paid route or its automatic free fallback. The owner can
explicitly select Free in Desktop to send the same question as a new free
request. Older journals without a matching question fingerprint remain under
review. The Desktop host marks an explicit free selection with the
`gyblos-explicit-free: free` request header on its owner-authenticated free-only
channel-chat route. Automatic and legacy clients omit the header.

With the buyer stopped, use the contributor command with the same `GYBLOS_HOME`
as the endpoint. The total is in USDC. Start the buyer after saving the change.

```sh
pnpm gyblos buyer when-exhausted continue 3
pnpm gyblos buyer when-exhausted ask
pnpm gyblos buyer when-exhausted stop
```

`stop` uses only channels that are already open and opens no new one. Exactly
one mode is stored. `ask` and `stop` keep an earlier continue limit in
`continue_budget_usdc` without applying it, so choosing **Continue** again in
the desktop app brings it back, or brings back one channel deposit if the
deposit was raised above the kept limit. The command always takes the total. "No
limit" is not kept: the key is left out. Earlier versions refuse a file that has
`continue_budget_usdc` with `"ask"` or `"stop"`; remove that line before going
back to one.

### Recharging an open channel

With `when_exhausted = "continue"` and `automatic` on, the buyer adds money to
the open channel instead of closing it and opening another one
([ADR 0065](adr/0065-recharge-an-open-channel.md)).

- After a paid answer that leaves less than that question could have cost, the
  buyer recharges in the background. The amount brings the unspent balance back
  to `deposit_usdc`. It must be at least a quarter of `deposit_usdc` and at
  least 0.01 USDC; the wallet, the wallet balance reserved for openings, and
  `continue_budget_usdc` can lower it.
- A question that does not fit waits up to 60 seconds for that recharge, or
  starts one of at least what it is missing. The wait does not start over when
  the question needs a new quote. When the wait ends, the time limit of the
  question starts again, so there is time to close the channel and open another
  one. If it still does not fit, the channel is replaced as described above. A
  question that fits never waits.
- A question that does not fit is refused before any recharge when a full
  replacement deposit would not fit in `continue_budget_usdc`, even if a smaller
  recharge would.
- A channel takes at most 5 USDC and 16 recharges in its life, and never holds
  more than 1 USDC unspent. None is signed before the first accepted charge,
  close to the expiry, once the channel reached its number of requests, while
  the channel closes, or while a payment to that seller is in doubt.
- The signed recharge is written to the journal before it is sent. The channel
  spends only its earlier balance until the buyer's own finalized read of the
  public RPC shows the new total and the seller acknowledged it. Until then the
  pending amount counts as committed, and the buyer sends the same signed
  recharge again, also after a restart. Once the buyer's read shows the
  recharge, the lists of channels, the money that returns and the money that
  replaces the channel count it, although the seller has not acknowledged it. If
  the seller never does, the whole unspent amount returns when the channel
  closes.
- A recharge that expired without landing is dropped. After a failure the buyer
  waits 60 seconds before it tries again on that channel.
- A recharge that is ready while another question runs waits until that question
  ends, and is signed only if its payment is settled.
- Closing or replacing the channel stops a recharge that was not signed yet. A
  channel that the buyer asked to close is not recharged again, even if the
  close got no answer, until the buyer restarts; if it is still open then, it
  counts as an open channel like any other.
- If a channel is retired while a recharge is still unconfirmed, that amount
  stays out of the available wallet balance until the channel's settlement is
  recorded, even when the recharge never landed.

### A seller that settles a channel early

A Gyblos seller settles a channel only when it closes it. A modified seller can
settle part of an open channel on chain. The buyer detects this from finalized
chain data and retires that channel: it never uses it again, and the request
continues without an error, a review or another approval.

- **Auto selection:** the request moves to another seller, preferring one with a
  usable channel so no new deposit is needed. Otherwise it opens a new channel
  with another seller. Once the buyer has moved on, it doesn't use the seller
  that settled early again, also after a restart. Only when no other seller
  answers does the buyer try one replacement channel with the same seller, as
  for a pinned seller.
- **Pinned seller:** the buyer keeps the seller and opens a new channel with it.
  A Gyblos seller refuses a new channel while it still holds the old one open;
  the request then fails with `BUYER_ROUTING_BUSY` and is never sent. Choose
  another seller, or wait until the seller closes the old channel.
- **Other sellers:** the retired channel blocks no other seller. It keeps its
  [committed amount](#multiple-sellers) until a verified refund, and its seller
  can't be used again by this buyer.
- **A second early settlement:** a seller gets at most one replacement channel.
  If that channel is also settled early, this buyer no longer uses the seller,
  also after a restart. Auto selection skips it, and with no other seller the
  request fails with `NO_SELLER_CANDIDATES`; a pinned request fails with
  `PAYMENT_SESSION_CLOSED`. Neither is sent.

Each seller that settles early can lock at most two deposits: the retired
channel and its one replacement. The journal's limit of 32 generations and the
wallet balance cap the total.

Hiding a retirement is best effort when two requests to the same seller overlap
at the moment it is detected: one of them can fail unsent with
`BUYER_ROUTING_BUSY` or `PAYMENT_SESSION_STATUS_UNKNOWN`.

The unspent part of the deposit returns to the wallet when the seller closes the
channel or when buyer withdrawal force-closes the retired generation after the
withdrawal grace. Until its final settlement is independently verified and
recorded, the retired channel's [committed amount](#multiple-sellers) counts
against the continue limit; afterwards it stops counting. Its signed usage stays
recorded as evidence. An uncertain payment on that channel still blocks requests
to its seller until it is reconciled; it is never retired. A seller with a
retired channel keeps its catalog row, so the row is never freed for another
seller.

### Multiple sellers

Every buyer keeps one channel per seller in a pool. `deposit_usdc` is the
deposit for each new seller channel. Three limits bound the deposits, and the
first one reached wins: the wallet balance (each new deposit must fit the
balance minus deposits still in flight; a signed deposit is in flight until its
channel account appears on chain or can no longer appear, unless the buyer never
sent it or the seller refused it because its fee payer is short), the continue
limit (`continue_budget_usdc`, which counts the live amount across sellers) and
`max_channels`. For example, a deposit of `"0.1"` and a continue limit of
`"0.2"` can fund two sellers at once; once one of those channels is closed and
its refund credited, a third seller can open.

When the wallet cannot reach the opening floor for a new deposit, and
`when_exhausted` is `continue` with `automatic` on, the buyer first observes its
idle channels, least recently used first. An unpinned request first moves to
another seller with a usable open channel that can answer it. When none can, the
buyer asks the seller it chose first for one new quote, no dearer than the first
and with no higher maximum, and closes idle channels for it. The channel of a
seller stopped for its token counts or for an undelivered answer does not count
as usable: when it is the only one, the first attempt already closes idle
channels. The rules below apply in every case. A channel the seller already
settled counts as zero, because its refund is already in the wallet. The buyer
then closes only as many of the others as the opening needs to reach the opening
floor, not the full deposit. If the wallet balance plus their estimated refunds
cannot reach the floor, none is closed. When a background check of a channel is
running, the question waits for it, up to `operationMs`, and then looks again
before it is refused for its balance. A refund can come in below its estimate;
then the buyer may close further idle channels. A refund recorded as unknown
counts as zero, so a second idle channel can be closed although the money came
back; the amounts stay exact. The question is refused if the floor is still not
reached. A seller whose turns are all taken answers busy; the buyer asks it
again for up to 30 seconds. If a close fails, the question is refused after
earlier closes ran, unless a free seller answers it. An idle channel has no
request, reservation, uncertain payment or pending state and is not opening or
closing; the seller being opened is never closed. The `max_channels` and
continue-limit checks run before any close. If an observation or a close fails
or does not return in time, the question is not sent to that seller. A free
seller can still answer an unpinned request with a reasoning level above `off`;
otherwise the question is refused with HTTP 429 `PAID_BUYER_BALANCE_FREEING` and
`gyblos_never_sent: true`. The idle channel may still be closing, and its refund
returns to the wallet when the seller settles it. Send the question again later.
Once the freed balance is in the wallet, the buyer asks the seller for a new
quote before it opens the channel, because a quote lasts at most 30 seconds and
can expire while the refund returns. The freed balance stays reserved for that
question, also when it moves to another seller, until it opens a channel, ends
or is cancelled, and for 15 seconds at most. Another question that needs that
balance waits and then looks again, at most 10 times. One question closes idle
channels once, unless the balance it freed cannot reach the opening floor of its
next seller. An API key reserves the maximum of the question before the first
close. Questions that arrive with an API key and have no chosen or fixed seller
close at most 10 idle channels in any 10 minutes, counted per running buyer, so
that a program does not move one deposit back and forth. A pinned seller with
`allow_pinned_fallback = true` is not fixed. At that limit nothing is closed and
the question is refused for its balance. A second question that also needs an
idle deposit releases another idle channel. If there is none, or if both choose
the same one, it waits until the first release ends and then looks again. A
question that was already waiting when a close failed does not repeat that
close: if the channel is still open, it is refused with the same code. An
unpinned request that may not free idle channels does not wait for that release,
and neither does a channel opened ahead of a question.

An unpinned question that cannot fund a second channel while another question of
the same buyer opens one, or uses the one that is open, waits its turn at that
seller and pays from that channel. The same holds for a channel that is still
opening for a question that was cancelled. It is refused with
`INSUFFICIENT_WALLET_BALANCE` only when that seller cannot take it either, for
example because it serves another model, and no idle deposit that the question
may free covers the opening. A question pinned to a seller, or for a seller the
user chose, does not wait for the channel of another seller.

A question asks for a new quote whenever its quote ends before its channel is
opened: a channel had to be closed, an idle deposit was freed, or the quote
expired while the question waited, while the seller prepared the channel or as
the deposit was signed. A quote with less than 10 seconds left
(`openingQuoteMs`) counts as ended for signing a deposit: the seller reads the
chain before it sends one, and a buyer cannot take back a deposit it handed
over, only wait until the chain proves that it can no longer land. A deposit
that was signed and not sent is sent with the new quote; no second one is
signed. It does so at most three times, and once more when a quote expires while
the new deposit lands or as the question goes out. When the last of the three
also ends, or the seller gives no new quote, the buyer asks another seller
within the configured price ceilings, which may need a new deposit. The question
ends instead when no other seller is left, when the seller was pinned or picked,
when this question already put a deposit in its channel, when the seller already
refused it because its channel had ended, or when the seller refuses the shorter
answer that the money available can pay for. A question that waited its turn for
the seller goes only to another seller it was also waiting for. When it ends, it
reports the expired quote, or `PAYMENT_SESSION_CLOSED` when a closed channel
ended the last quote and the seller had kept giving new ones. A quote that
meters its model in a way the buyer does not accept for it is refused before any
deposit, and the buyer chooses among the other sellers. Each new quote is
compared with the first one: its maximum cannot rise, and its rates stay within
what the question allowed.

A quote can expire as the question goes out in two ways. The buyer can see it
before it writes the question, and then nothing left the buyer. Or the seller
can refuse the question because its quote expired on the way. In that case the
buyer asks for a new quote only when it showed no text of the answer, the seller
reports the channel open with nothing reserved, and the channel total is the one
in the buyer's journal; the buyer signed nothing for that question. Otherwise
the question stays in doubt, as with any other failure after it was sent.

A seller whose listing ends while the channel opens is treated like a quote that
expired: the buyer asks the same seller once more and sends the question on the
channel that is already funded.

If the seller is busy when the question goes out with the new quote, the
question [waits its turn](#when-the-selected-seller-is-busy) at that seller,
which holds the deposit, and asks for another quote when its turn comes. The
buyer opens no second channel for it. If the wait ends first, or the buyer is
set to refuse busy sellers, the answer is `BUYER_ROUTING_BUSY`. A quote that
expires again after that wait ends the question.

A question for a seller whose channel this same buyer is already opening, for
example because the person picked that seller in the app, waits for that opening
and uses the channel; it makes no second deposit. Before each paid question the
buyer checks the seller's channel in its journal and on chain. A read that fails
is repeated after 0.25 seconds and again after 1 second. A check that takes 10
seconds without an answer gets one second try, inside the time limit of the
question. Only then is the question refused, unsent, with
`PAYMENT_SESSION_STATUS_UNKNOWN`, so that refusal can take about 20 seconds. A
payment in doubt is not repeated this way: it blocks its seller at once.

A failure after the seller answered that the channel is open, and before the
question goes out, ends the question with `gyblos_never_sent: true`: a lost
connection, the last check of the seller, a refused permission, or a question
that is stopped or whose time runs out. The buyer knows it because it records
the moment before it writes the question. The channel stays open for the next
question. An API key gets its reserved amount back at once, also when the
question ends while its channel opens, because the messages that open a channel
do not carry the question. The buyer returns that amount only when the question
never started to leave and its journal shows no trace of it.

Two cases still carry `gyblos_never_sent: false` although the question did not
leave. One is a question that ends while the deposit of a new channel may have
left the buyer and is not confirmed: it is stopped, its time runs out or a check
fails. The other is a question that is stopped, or whose time runs out, while
the buyer connects to send it; an API key then gets its amount back a few
seconds later, when the buyer has checked its journal.

If there is no answer with the new quote either, the buyer says that the
question was not sent only when no seller received it. If the seller received it
the first or the second time, the answer is `PAYMENT_SESSION_REQUEST_DECLINED`
with `gyblos_never_sent: false`: nothing was charged. A person who stops the
question while the buyer checks a refusal ends it, and it is not sent again.

With `gyblos_uncharged: true`, that code says "The seller declined this question
and charged nothing. Ask again.", and the terminal chat does not add that the
request may have been sent. With that proof, an engine failure and
`PAID_EXECUTION_UNSUPPORTED` say "The seller can't serve this request. You were
not charged." Without it, for example when only the seller says that it
declined, or when part of the answer was already shown, the cautious text stays.

The desktop app permits one send for each message. A refusal that charged
nothing gives that permission back when the same question will be sent again,
after an expired quote, an engine failure or a busy seller, unless the app has
already taken the permission back.

When the open channel cannot cover a question, the buyer closes it before it
opens the next one with the same seller. If the seller does not finish that
close within 20 seconds (`operationMs`), the question ends with
`PAID_EXECUTION_TIMEOUT` and `gyblos_never_sent: true`, because it had not left
the buyer. The old channel goes on closing, and the buyer opens no channel for
that question. Until the close is final, a later question to the same seller
asks for it again and can end unsent too; after that, it goes to a new channel.

If the seller refuses that close, or answers it with something that does not
match the channel, the question ends with `PAYMENT_SESSION_UNAVAILABLE`, and the
buyer trusts only the chain to know whether the channel closed. If the seller
says that it cannot verify the close, or reports amounts that the chain does not
show, the buyer keeps reading the chain until the question ends. A seller that
answers busy makes the question wait instead.

The buyer never repeats the code that the seller sent for a question that was
not sent, here or when it prepares the channel for a long question: a seller
could otherwise make it say that a deposit was refunded or that a channel had
closed. An expired quote is the exception: the buyer asks for a new one.

The buyer does not say that a question was not sent when the seller already
received it, refused it as busy, and the next attempt then ended at the close of
the spent channel. That answer carries `gyblos_never_sent: false`; nothing was
charged, and an API key gets its reserved amount back.

The same is true when every attempt ends in busy. A seller can say that it is
busy after it received the question; the buyer then proves that nothing was
charged before it waits or asks another seller. When the connection is lost
during that check, the buyer connects again and repeats it for up to 20 seconds
(`operationMs`). If nobody answers, the code is `BUYER_ROUTING_BUSY` (429) or
`BUYER_ROUTING_QUEUE_TIMEOUT` (504) with `gyblos_never_sent: false` and
`gyblos_uncharged: true`. Asking again is safe, so the answer has no
`x-should-retry: false`, and the desktop app says that the seller declined the
question before charging. When no seller received it, both codes still say
`gyblos_never_sent: true`.

The time limit, and any other failure that provably comes before the next
attempt is sent, are reported with the same two fields and with
`x-should-retry: false`, except when no seller can be reached any more: asking
again is safe then too. The code is the one of that failure, for example a
wallet without enough USDC or the limit of an API key. It is
`PAYMENT_SESSION_REQUEST_DECLINED` when the failure's own text would claim
something about a deposit that is not proven. As soon as another seller receives
the question, the earlier refusal no longer counts. The desktop app frees the
amount it held for the message whenever `gyblos_uncharged` is `true`, and says
that the seller declined the question before charging. A question that can still
be charged never gets that field.

When the seller refuses the connection before the question is written to it, the
buyer asks another seller or waits, as it does for a busy one
([Buyer routing](#buyer-routing)). If its settings refuse to wait, or the last
seller it tried still refuses when the wait ends, the question ends with
`PAID_EXECUTION_PEER_MISMATCH` and `gyblos_never_sent: true`. The wait ends 20
seconds before the 180-second limit, or after `queue_wait_ms` with `wait`; when
another seller said that it is busy, the question ends then as busy. With
`reroute`, a seller that was not asked yet is still asked after that. If the
limit itself comes while the buyer is still connecting, the code is the one of
that limit: `PAID_EXECUTION_TIMEOUT` or `BUYER_ROUTING_QUEUE_TIMEOUT`. Neither
the terminal chat nor the app says that such a seller is busy. This covers
preparing the channel, opening it, closing a spent one and sending the question.
The question leaves nothing pending in the buyer's journal, so the channel can
be used or closed even if the seller does not come back. A refusal while the
signature of an answer is sent is not reported that way: the answer is delivered
and its payment stays pending with that seller.

A new channel is different once its deposit is signed: the buyer hands the
deposit over again until the quote ends. If the seller still refuses, the buyer
looks for the deposit on the chain, and the question ends with
`PAYMENT_SESSION_OPENING_ABSENT` or `PAYMENT_SESSION_OPENING_PENDING`, also with
`gyblos_never_sent: true`.

The command-line buyer refuses to start from a `config.toml` that still sets
`total_deposit_usdc`, with `BUYER_TOTAL_DEPOSIT_RETIRED` and a message to remove
that line; an older `selection.json` with a shared total is refused the same way
instead of being migrated. Any buyer settings save (the `gyblos buyer` settings
commands, or the desktop paid maximum) removes the retired key, or migrates the
older file without it, and keeps every other setting. The desktop app does the
same each time it starts the buyer, without asking or showing an error, and
leaves a file without retired keys untouched. A settings command that fails
changes neither file. The command prints one line per removed key; for
`total_deposit_usdc` it says that the continue limit (`continue_budget_usdc`)
now bounds open deposits. Without a continue limit the buyer can hold up to your
wallet balance in open channels; to keep the old cap, set `continue_budget_usdc`
with `gyblos buyer when-exhausted continue <total USDC>`.

- The normal selector picks the seller. Going A → B → A reuses A's original
  channel and cumulative total, also after a buyer restart.
- All channels share the buyer wallet, buyer NodeId, network and asset. A seller
  whose owner, payment keys, network, asset or terms change can't replace its
  old channel.
- A seller whose fee payer can't pay the rent of a new channel (the channel
  account and its token account), the opening transaction's fees and the fee
  payer's own rent minimum refuses the opening with
  `PAYMENT_SESSION_FEE_PAYER_RENT` before it sends the deposit, including a
  stored opening retried later. Nothing reaches the chain, and the buyer reports
  the refusal as never sent with a reason to choose another seller. Until the
  chain proves that no deposit landed, the reason says only what the seller
  claimed, and the buyer checks the deposit on chain before it pays this seller
  again. If the deposit was already sent and the chain finalizes it as failed
  for the same reason, no funds move, and the buyer reports the same never-sent
  reason once that failure is final. If an earlier deposit of the channel may
  still land, the seller answers `PAYMENT_SESSION_UNAVAILABLE` instead, and the
  buyer checks the chain before it retries. The check is read-only and runs
  before the deposit of each channel, so a renewal is checked when its opening
  is sent; `doctor --online` fails with `FEE_PAYER_RENT` until the fee payer
  holds the amount.
- `max_channels` (5 when omitted, at most 16; set it with
  `pnpm gyblos buyer max-channels <1-16>` while the buyer is stopped) caps the
  channels open at once: every row that isn't closed or returned counts, an
  expired one included until its deposit is back. A new seller beyond it is
  refused before any deposit with `PAYMENT_SESSION_LIMIT` and a detail naming
  `max_channels`; a seller with a live channel, including its same-seller
  replacement, is not new. A seller whose channel is closed and returned, or
  whose opening never funded a deposit, counts as new when it comes back. The
  pool checks the count again inside its allocation step, so two sellers opening
  at once can't exceed it.
- The catalog holds at most 16 rows. When all 16 are taken and a new or
  returning seller needs one, the buyer frees one row in the same catalog write
  that adds the new row, choosing the earliest expiry. A row whose seller
  charged part of a cut question is freed only when no other row can be, because
  the buyer refuses to send that question again while the row is listed. Only a
  row whose channel is closed with its refund credited, or whose opening never
  funded a deposit and is not being opened by this process, can be freed, and
  only when it has no request in flight, no uncertain or pending payment, no
  recoverable request and no retired channel. The adopted single-slot row is
  never freed. With no such row the seller is refused with
  `PAYMENT_SESSION_LIMIT` before any deposit. A freed seller's journal stays
  unchanged under `batch-channels/<nodeId>`.
- A freed seller that comes back is added to the catalog again exactly as it
  closed, then renewed in place: its closed channel stays in the journal history
  and a new channel opens. A refusal from its 32-generation history limit or
  byte reserve, or from an earlier early settlement, happens before any catalog
  change, and a failure during the renewal restores its closed row.
- In sequential mode the buyer runs at most two requests on different sellers,
  one per channel. A [negotiated block window](#concurrent-block-sessions)
  allows overlapping requests on one channel within both peers' limits. When the
  buyer's other request holds the chosen seller and no other seller qualifies,
  the new request waits for that seller instead of failing, until its own
  cancellation or deadline.
- When the chosen seller refuses before anything is sent, because its channel
  ran out under `ask` or `stop` (`PAYMENT_SESSION_REPLACEMENT_REQUIRED`), the
  wallet can't fund a deposit (`INSUFFICIENT_WALLET_BALANCE`), or the continue
  limit or `max_channels` is reached (`PAYMENT_SESSION_LIMIT`), an unpinned
  request moves to another seller that already holds a usable open channel under
  the same price limit. When the wallet is what is short, it can also move to a
  dearer seller with an open channel, the cheapest of them, within the
  configured price ceilings and the key's limit
  ([ADR 0069](adr/0069-dearer-open-channel-when-the-wallet-is-short.md)). If
  none takes it and the refused seller was chosen for a reasoning level above
  `off`, it goes to a free seller at `off`. The free seller is tried before idle
  channels are closed, except when a stopped seller holds one of them. The buyer
  waits for the free seller while it is busy, at its request limit or still
  closing its last connection, under the same limits as any other wait. If
  another seller with an open channel is busy too, the first of the two that can
  answer takes the question and no deposit is freed; if neither does in time,
  the refusal stays a 402. The free seller is also tried when a channel step
  fails before anything is sent (the wallet or the channel cannot be read, or a
  close does not finish), except a failed channel opening. While a deposit is
  still being freed for an unpinned request, it is asked for a quote once,
  without waiting; if it gives none, `PAID_BUYER_BALANCE_FREEING` stands. When a
  seller that may be free is only away for a moment, the refusal is returned as
  a retryable 503 with its details, including the wallet amounts, and
  `Retry-After` when it is known. A question too long for the free seller is
  refused as too long. In `continue` mode with automatic channels on, a short
  wallet frees idle channels for the chosen seller (see Multiple sellers) when
  the move finds no seller; a request pinned to a seller or to a seller the user
  chose frees them at once. If the idle channels cannot fund the opening either,
  the refusal stands.
- The committed amount counts every live channel (open, idle, expired, opening
  or uncertain) and every retired channel whose final settlement isn't recorded
  yet. Each one counts its full first deposit or, after a
  [recharge](#recharging-an-open-channel), what it still holds with a pending
  recharge included, whichever is larger. A channel closed with its refund
  credited, and an opening that never funded a deposit, count zero. Charges are
  inside the deposit and never count on top. Refunds are credited once and
  survive restarts. A renewal must fit: the other sellers' live amount, this
  seller's retired deposits, the old channel's amount when it is retired, and
  the new deposit, together within the continue limit.
- Lowering the continue limit below what is committed blocks new deposits;
  recovery and closure under the original terms still work.
- `/settle` tries every seller and reports an aggregate only when every proof
  exists. One offline seller can't fake a total or stop the others from closing.

An uncertain request blocks new free and paid requests to its own seller until
recovery resolves it. Requests to every other seller continue at once and don't
wait for it. The deposit of the channel in doubt stays committed: it counts
against the wallet, the continue limit and `max_channels`, also while the wallet
still shows a deposit that is on its way. The reasons are in
[ADR 0050](adr/0050-payment-in-doubt-blocks-one-seller.md). A payment record
that can't be read or written, or that contradicts the catalog, still stops
every request.

When the connection is cut after a question was sent and before any part of the
answer arrived, the buyer asks the seller for that proof within the same
request, for at most 4 seconds. If the seller proves that nothing was charged,
the buyer releases the question at zero and asks again, up to 3 times. Without
the proof, the request ends with the error and the question stays in doubt
([ADR 0070](adr/0070-ask-again-when-a-question-is-cut-unread.md)).

The buyer does the same when the seller's engine fails before any part of the
answer arrived, for example because its provider answers 429 or 503. With the
proof, it asks the same seller again after 2, 5 and 15 seconds, each time with a
new quote. Cut questions and engine failures share the limit of 3. During the
pause the question reserves nothing and keeps no connection to the seller. The
seller gives no price while its engine is not ready: a try waits at most 10
seconds for one, and that time counts as part of the next pause. A pause that
does not fit in the time of the question is not started, and the request then
ends with `PAID_EXECUTION_ENGINE_UNAVAILABLE`
([ADR 0074](adr/0074-ask-again-when-the-sellers-provider-fails.md)).

A single-seller journal from before the pool existed is adopted in place and
counted first. The file never moves, and its closed channels stay in it as
history. A renewed single-seller journal joins with its closed generations'
verified charges recorded as evidence, not as committed amount; every read
cross-checks the catalog against the journal and fails closed on any mismatch.

A request sent without an answer is settled with its seller, not by the buyer
alone. The buyer asks that seller for its snapshot, retrying a few times over up
to about 15 seconds. It does so at startup, in the background (after one second
at first, then with waits that double up to one minute) and when a new request
wants that seller. The seller's proof is a snapshot with that channel still open
and the buyer's total: the seller has charged nothing the buyer does not know
about.

- If the seller no longer holds the request, the buyer releases it and keeps the
  channel.
- An updated seller drops it on the buyer's stop notice or next request, as
  described below, and the channel stays open.
- If an earlier seller still holds it, or a seller answers the next request as
  busy with that amount still reserved, the buyer closes the channel with the
  total both agree on. The rest of the deposit returns to the wallet and the
  next request opens a new channel. A request refused this way was never sent.
- A seller that is answering another buyer refuses the request with
  `PAID_EXECUTION_BUSY`. The buyer asks for the snapshot until the seller gives
  it, releases the request at zero and keeps the channel, however many times
  this happens. An earlier seller has one busy code for everything: when nothing
  is reserved, the buyer keeps the channel and closes it only if the seller
  refuses the next request on it the same way.
- A request that is stopped while the buyer waits for that snapshot ends at
  once, is never sent again and is not charged. Without the snapshot, that
  seller stays blocked until the next check gets it.
- A busy refusal that arrives after part of the answer was shown proves nothing:
  the request stays in doubt.

Until that proof arrives, or the channel settles on chain, that seller stays
blocked and nothing is released. A seller that answers with a different total or
state is reported as `PAYMENT_SESSION_UNVERIFIED`. If the seller stays silent,
or answers for another channel, the retries end as
`PAYMENT_SESSION_STATUS_UNKNOWN`. Automatic selection leaves the seller out
while another one qualifies. When it is the only one left, the buyer first waits
up to 10 seconds for that proof and then asks it. While the only other seller is
busy, the buyer waits one second at most for that proof and then goes back to
the busy one. A request fixed to it is refused unsent with that code. For a
request the buyer never signed, `/settle` does not close the channel while the
seller refuses the proof, stays silent, or answers for another channel.

After a buyer is killed in the middle of an answer, the seller can keep the old
connection, and answer busy, for about 30 seconds. An updated seller is free as
soon as that buyer starts again and sends the stop notice.

An answer that was cut after part of it was signed ends with the seller's close.
Once that charge and refund are verified, the channel is a closed channel like
any other: automatic selection can use any seller, paid or free, and the same
seller can open a new channel. The interrupted question itself stays refused for
the same key while that seller is in the catalog. The same holds when the buyer
signed a part, in the middle or at the end, and the settlement does not include
it because the seller closed before that part arrived; if nothing of that answer
was charged, the question can be asked again. When the missing part was the last
one, a buyer that is still running does not choose that seller again until it
restarts.

An answer that is paid whole ends the same way when its seller closes the
channel before the buyer knows whether that payment arrived, for example because
the computer slept. The final settlement on chain decides: a total that includes
the answer counts it as paid, and a total that ends just before it counts
nothing for it. Then the next question opens a new channel with that seller.
While the chain cannot be read, or if the total matches neither, that seller
stays blocked. A journal that an earlier release left blocked this way works
again without any step. A reservation of an API key that was not finished gets
the amount that the settlement shows. A key that already counted the answer as
approved keeps that amount.

The seller keeps an unaccepted request until the same buyer sends its next one
on that channel. A buyer can't start another request while it holds a signature
the seller has not acknowledged, so that next request proves nothing signed is
pending. If the earlier request has no accepted payment and its generation has
ended, the seller drops it, with any bill the buyer never approved, and answers
the new one on the same channel with no new deposit. This also frees a channel
an earlier version left busy, after either side restarts. While the earlier
answer is still being generated, or once a block of it was paid, the new request
fails with `PAYMENT_SESSION_BUSY` as before. A dropped request can't run or be
charged again and still counts toward the channel's request limit.

## Conversations and streaming

### Terminal conversation history

`pnpm buyer:chat` keeps confirmed user and assistant turns in memory and sends
the whole conversation with each question. It keeps an answer only after the
stream ends with a valid terminal and EOF; partial text is provisional. A cut or
uncertain result ends the chat, and the prompt is never resent. Nothing is
written to disk, and a restart starts with an empty history.

Every earlier turn is input again, so you pay its input tokens again. The
session avoids a new deposit, not that cost. The conversation must fit:

- the terminal's 64,000-byte limit for the whole history plus the new question;
- the session's content bound (including tools), 1 MiB, or 256 KiB with a seller
  of an earlier release, 1024 messages and up to 32,768 output tokens;
- the model's context and the signed quote's budget.

Input that doesn't fit is rejected before sending, never trimmed. The chat then
suggests `/new`. Without a session, `pnpm buyer:chat` accepts one user turn per
paid question.

Control queries and receipt exchanges have their own admission and don't hold a
generation slot. Neither the answer nor the next question waits for receipt
storage, and a receipt failure never retries the prompt.

### Long requests

A request above 128 output tokens or 64 KiB of input is a long request. Update
sellers before buyers when rolling out these higher bounds
([upgrading](#upgrading-and-downgrading)).

- Before signing a deposit for a long request, the buyer confirms support with a
  request-bound PREPARE. Older sellers reject the probe, and so does a seller
  whose operator set `[limits] long_requests = false`. The buyer then tries
  another seller; if none accepts, the answer explains that the seller must
  update or has long requests off. There is no fallback to 128 tokens.
- When the model's tokenizer has certified boundaries, a long request that
  cannot call tools must use [block checkpoints](#block-checkpoints): the seller
  refuses it over the whole-response protocol at EXECUTE. PREPARE does not carry
  the input, so a long whole-response PREPARE is admitted and the distinction is
  enforced at EXECUTE. A long request that offers callable tools uses the
  whole-response protocol; tool choice `none` can still use blocks. A long
  request for a model without certified boundaries (declared usage, or a
  recounted profile such as Qwen3.6, Qwen4 or DeepSeek V4.1 without them) also
  runs whole. A channel opened without blocks, for example by a declared first
  request, can't carry a long request that needs them: that seller refuses it
  and the buyer tries another. This lasts until a request within the former
  bounds opens that seller's next channel.
- Financial signatures and channel recovery keep their original formats.
- Every request has an absolute deadline that progress never extends: 180
  seconds within the former bounds; for a long request, 180 seconds plus 10 ms
  per estimated input token (4 bytes each) plus 100 ms per output token above
  128, at most 20 minutes (`batchRequestMs`). The seller stops generating at
  that deadline and closes the stream 5 seconds later. The buyer's own limit
  also covers preparing and opening the channel, so it adds the opening window
  and 10 seconds.
- During a long request the seller may send content-free progress frames, at
  most one every 10 seconds. They renew idle timers but authorize no payment.
  The buyer refuses progress on a request within the former bounds and after 128
  frames.
- The input is billed with the first answer block, so a long request cut while
  the seller still reads it pays nothing. A seller counts unpaid time per buyer,
  with one budget for every paid request: an answer cut without a signature
  counts its duration, or 75 seconds for every 4,096 output tokens it delivered
  when that is more, and never above 300 seconds (so at most 8 per hour). An
  answer that the buyer stops with a notice
  ([ADR 0047](adr/0047-stopped-answer-pays-delivered.md)) never counts once it
  has text. A failure of the seller's own engine, connection or internal state
  never counts, with one exception: an answer the engine got wrong counts, for
  its duration when no text was sent, so a faulty engine can pause an honest
  buyer at that seller for up to an hour. An answer that ended but cannot be
  served can count too. So can a request that reaches its deadline. An answer
  that completes without a new payment counts until the buyer approves its bill,
  and keeps counting when that bill charges nothing, also when the buyer sends
  its signature again. After 10 minutes in one hour, the seller refuses that
  buyer's paid requests with `PAID_EXECUTION_BUDGET_EXHAUSTED` until the hour
  passes, and the buyer reports `PAID_BUYER_SELLER_PAUSED`. The count is per
  NodeId and in memory.
- Nothing reaches the HTTP client before the first text, so a client must wait
  up to the absolute deadline for response headers. Node's `fetch` gives up on
  headers after 5 minutes by default; raise that limit for long agent requests.
  `pnpm buyer:chat` uses Node's `fetch` with its default limits, so its turn
  ends after 5 minutes without text even when the request itself is still within
  its deadline.
- The deadline is a ceiling, not a promise: the engine must still produce its
  first output within its own limit (about 3 minutes), and a seller that
  measured its reading speed refuses at quote time an input it cannot read in
  time.

### Streaming

The seller streams ordered text fragments and ends with one terminal that
carries the complete text. Streaming API callers receive fragments as the engine
produces them. Complete-response callers read and verify the same stream without
publishing fragments. The terminal's text must equal all fragments, and EOF is
required before the buyer approves usage. Frames, total bytes and the number of
events are bounded, and every wait uses the request's original deadline.

### Stopping an answer

Stopping a paid answer ends it early; it doesn't cancel the payment
([ADR 0047](adr/0047-stopped-answer-pays-delivered.md)). The buyer sends a stop
notice on `gyblos/session-stop/1`, the seller stops the engine and bills the
input plus the text it delivered, and the buyer verifies and signs that bill
like any other. The same channel then takes the next question. Ctrl+C in
`gyblos buyer chat` and a client that disconnects from the local API both stop
the answer.

- Without delivered text the request is released on both sides and costs
  nothing. A question still waiting for its turn is never sent.
- An answer that ended before the notice arrived keeps its full bill.
- With checkpoints, the approved blocks are paid and the stopped answer ends as
  a complete one, so the question can be asked again.
- The buyer waits up to one second for each reply to the notice and up to five
  for the bill. If the seller doesn't know the notice or doesn't answer, the
  buyer cuts the connection. It never cuts it while a signed block is waiting
  for its text. If the five seconds end during that wait, the buyer waits up to
  five more after the text arrives. If another block is being signed when those
  end, the buyer also waits for that block's text.

If the connection or the buyer's program ends before a bill is signed, nothing
new is approved. The buyer sends the notice for that request when it returns,
and its next question to that seller [releases it](#multiple-sellers). Once
verified usage is durably approved, stopping can't revoke it; recovery only
resends that original approval.

### Cache reads

The buyer requests `cache_usage_v1` in the options of `offer.request`. Only the
seller's signed `offer.options` can confirm it. An older seller can omit the
option, and an older buyer never asks. Either case retains the original rates
and usage fields. The discovery catalog still lists just input and output.

If a seller explicitly rejects the offer request as invalid, the buyer can ask
once without the automatic option on a standard request when the caller supplied
no options. A long input or long answer uses its own refusal handling. With a
cache price ceiling the buyer always asks that once first, without the ceiling
and with the input ceiling lowered to it, because an older seller can't read the
field. That question keeps the promo code. Only if the seller refuses it too
does the buyer ask a last time without the code. These retries happen before
execution. They never replay a prompt, a reservation or a payment.

A cache rate that one seller quotes binds only that seller. When the question
moves to another seller, the limits are the two listed rates and the cache price
ceiling the user set, if any.

With the option, the quote can include `prices.cachedInputAtomicPerMtok` from
the [seller's configuration](configuration.md#price). It ranges from zero
through the regular input rate. Missing means the regular rate. A free or paid
result can carry `usage.cachedInputTokens` even without a separate rate. The
field counts engine-reported reads within total input. A measured zero is
explicit. An unavailable count is omitted and gives no discount. The buyer
rejects a count outside the input total or one sent without agreement. Even a
pinned tokenizer cannot prove which tokens the engine reused.

Promo codes reduce the read rate along with input and output. A separate cache
price ceiling applies to the effective read rate, so dropping a discount can
exceed that ceiling even if the regular input rate falls.

For a completed answer let `I` and `O` be the input and output totals and `C`
the valid read count, using zero for the calculation when absent. Using the
signed rates per million, the metered price in atomic units is
`ceil(((I - C) × inputRate + C × readRate + O × outputRate) / 1,000,000)`. The
calculation rounds up once, after summing all three products. The charge still
respects the signed maximum. The reservation covers the entire input at the
regular rate. A discount never raises a spending limit or changes the request's
payment path.

### Block checkpoints

When both peers support block checkpoints and the model's tokenizer has
certified safe boundaries, the session approves usage block by block during a
response:

1. The seller targets a certified prefix of 64 output tokens. On an
   [experimental windowed channel](adr/0110-funded-stream-admission.md) with a
   negotiated width of 2 through 128, the first target is eight tokens and later
   targets are 64 more tokens. Wider windows keep the uniform target. An
   explicit target applies to every block. A first block also covers the input
   usage and must fit the signed request ceiling and remaining deposit.
2. The buyer verifies the prefix and durably signs its cumulative total before
   the seller sends the next block. These signatures submit no transaction.
3. The final block is sealed. The seller first sends only its token count, its
   charge and a hash of its content, salted with a random value that the buyer
   can't guess. The buyer checks the count of its own input, the price, the
   request ceiling, the deposit and the increase over already certified output,
   then signs. A sealed first block may claim at most the protocol's 8-token
   unstable-tail allowance and a later sealed block at most the block target
   plus that allowance; before sealing, the seller checkpoints the final
   certified prefix, when one exists, whenever the remaining output exceeds that
   allowance. A tail without a certified boundary beyond that bound fails
   unpaid. Only after the seller durably accepts that signature does it send the
   final text. The buyer checks it against the hash and recounts it before
   delivering it.
4. Settlement stays one final operation over the highest accepted voucher; the
   unused deposit returns to the buyer.

With a negotiated read discount, interim checkpoints include no cache count.
They value all input at the lower rate so a later cache hit cannot require
reducing a signed amount. The sealed final block uses the measured reads or,
without a measurement, the regular input rate. An interrupted response keeps the
amounts already approved. When an answer is cut before the engine reports its
reads, all its input is valued at the lower rate, with or without blocks, and
its cache count is the whole input. The same applies when the seller ends an
answer at its second tool call because the buyer asked for only one. An answer
stopped before its measurement can already hold the complete text.

The seller's unpaid exposure is one intermediate block, not a fixed amount. With
a negotiated read discount, the difference between the regular and the cached
input price is also unpaid until the final block is approved, so a lower cached
price, and most of all `"0"`, raises that exposure. A block ends only at a
certified boundary, so text without one (for example, text with no spaces
between words) arrives in the final block. Because that block is sealed, a buyer
can't read it without paying for it first.

The risk of the final block is the buyer's, bounded by the certified-output
increase, the signed quote's maximum for the request and the deposit:

- If the revealed content doesn't match the hash or the claim, the request fails
  with `PAYMENT_SESSION_BINDING`. If its recount differs from the claim, or it
  calls a tool the request didn't offer, it fails with
  `PAYMENT_SESSION_UNVERIFIED`. In each case the signed amount stays signed, the
  delegated key that sent it is charged that amount, and the channel takes the
  next request.
- If the connection breaks between the signature and the reveal, that block's
  content is lost. The buyer asks the seller what it has accepted. If that block
  is not in it, the buyer never sends its signature again and closes the channel
  without paying for the block.
- When the seller has accepted the signature and the reveal then fails or
  doesn't arrive, the buyer stops choosing that seller for the rest of its
  runtime.

A tokenizer without certified boundaries uses one approval for the whole result.
A cumulative voucher is not a usage receipt; see [receipts.md](receipts.md) for
receipts.

### Tools

With a payment session, the buyer endpoint supports tools on a priced offer, as
it does on a free one. The shared inference package validates capabilities,
keeps system, history and tool turns, and measures the result. Tool-call output
is not a certifiable text prefix, so a priced request that offers callable tools
uses whole-response execution even when its model can checkpoint text: the
seller generates the answer, the buyer verifies the complete result, and only
then does the buyer sign. For a recounted offer that verification recounts the
result; for a declared offer it validates provider-reported usage against byte
bounds. Every recounted profile renders tools
([ADR 0079](adr/0079-recount-tools-for-every-model.md)), and the request uses
this path even when the answer is text only, because its shape is unknowable
before generation. Because requests are sequential, the seller does not start
another request on that channel while that approval is pending. Tool choice
`none`, and tool-result history without currently offered tools, still use block
checkpoints. Long requests that offer callable tools use the same whole-response
path, under the deadlines and per-buyer unpaid budget above. Tool definitions
and results count toward the input bound, and tool-call output counts toward
tokens even when the text is empty. The API client runs the tools, never the
node, the chat or the desktop app.

An offer with a signed [block window](adr/0108-interleaved-block-approvals.md)
uses the negotiated block protocol on its own connection. The buyer rejects
requests that allow tool calls with `PAID_EXECUTION_UNSUPPORTED` before opening
or reserving on that channel. Use a standard sequential offer for tool calls.
Tool choice `none` and tool-result history alone remain eligible for blocks.

## Buyer routing

### Free or paid by signed quote

`pnpm buyer` (the buyer endpoint) and `pnpm buyer:chat` (which starts its own
buyer) share one buyer runtime. Before it chooses how to execute, the buyer
verifies discovery, the owner–NodeId binding, public-record replay protection,
selection and the signed quote. Then the quote decides:

| Signed prices   | Required quote budget | Execution                                                   |
| --------------- | --------------------- | ----------------------------------------------------------- |
| Both `"0"`      | `max_usdc = "0"`      | Free channel, with the seller's free caps and replay checks |
| Either positive | Positive `max_usdc`   | Paid through the configured payment session                 |

The configured `request.max_usdc` is a spending ceiling, not a paid-mode switch:
a positive ceiling also accepts a free offer. The chosen executor receives the
same verified winner and signed quote and never selects again. Routing adds no
free-first preference. The quote may carry a lower reasoning level than the one
asked for, and never a higher one
([ADR 0059](adr/0059-reasoning-levels-from-agents.md)).

A paid request also needs a quote on the network of the buyer role's mint:
mainnet for mainnet USDC, devnet otherwise (`BUYER_PAYMENT_NETWORK_MISMATCH`
otherwise). A declared offer (no pinned tokenizer) bills the provider's usage:
the buyer approves it only within the request's byte bounds
(`declared-usage.ts`) and runs it without blocks. On a channel that already
checkpoints recounted requests with the same seller, it runs over the
whole-response protocol on that same channel, so no new deposit is needed. A
recounted request that offers callable tools uses the same whole-response path.

Selection errors:

- `SELLER_PRICE_ABOVE_BUDGET`: a seller offers the model at an acceptable
  reasoning level, but every listing costs more than `request.max_usdc` or
  `price_ceilings`. Raise `max_usdc` with `gyblos buyer max <USDC>` and the
  price ceilings with `gyblos buyer auto`. A `max_usdc` of `"0"` admits only
  free listings. The free buyer (`pnpm buyer:free`) always uses a zero budget,
  so it reports this case as `NO_SELLER_CANDIDATES` (no free seller is available
  now), with `Retry-After` when a free seller is cooling down.
- `PAYMENT_SESSION_PRICE_CHANGED`: a request that names a listing
  (`gyblos_seller_choice`, the desktop's confirmed listing) finds the seller
  quoting a higher input or output price than that listing. Nothing is sent or
  charged. The 400 body carries `gyblos_never_sent: true` and `price_change`,
  with the listed and live prices in atomic units per million tokens for input
  and output, and each `change_basis_points` (`100` is 1 %; `null` when the
  listed price is zero). Send the new listing to accept the new price. A live
  price must also respect any authorized cache read ceiling, even if a coupon
  expires or a replacement offer omits the read rate. When read rates enter the
  comparison, `price_change.cached_input` carries the same fields as `input` and
  `output`. A live quote of zero for both input and output is answered on the
  free route, and nothing is paid.
- `PINNED_SELLER_REJECTED`: the pinned seller failed a check, including price.
  `gyblos buyer start` (with `--prepare` too) and `gyblos buyer chat` say which
  one and what to do: the price limits, the maximum per answer, the model, a
  NodeId that was not found, or a seller that is not answering. For a seller the
  buyer has not reached, they read the index again for at most 3 seconds. When
  they can't tell, the general text stays. The desktop app keeps the general
  text. The buyer confirms the pinned seller's channel first: when its journal
  records, or this buyer process observed, that channel closed or retired, the
  refusal is `PAYMENT_SESSION_CLOSED` instead.
- `NO_SELLER_CANDIDATES`: no eligible seller offers the model, whatever the
  budget; or, for the free buyer, no free seller is available now; or the seller
  an unpinned request was waiting for stopped answering.
- `SELLER_VERIFICATION_UNAVAILABLE` (503): the network did not answer the
  identity check of the pinned seller, or of a seller when no other can serve,
  also after repeating it. The text is
  `Gyblos could not verify this seller on the network. Nothing was sent or charged. Try again in a moment.`
  The answer carries `gyblos_never_sent: true`
  ([ADR 0095](adr/0095-unanswered-identity-is-not-a-refusal.md)).
- `SELLER_RATE_LIMITED` (429, with `Retry-After`): this buyer reached the
  seller's requests per minute, no other seller can answer, and the time left
  does not fit in this request or `on_busy` is `reject`. The text is
  `You reached this seller's limit of questions per minute. Your question was not sent and nothing was charged. Ask again in 23 s.`
  with the seconds left. The answer has no `x-should-retry: false`, because
  asking again is safe.
- `PAID_BUYER_SELLER_STOPPED` (503, with `Retry-After`): the buyer stopped the
  only seller that could answer, because it overbilled
  ([ADR 0062](adr/0062-stop-an-overbilling-seller-for-an-hour.md)). The text is
  `Seller paused for 47 min: its bills looked too high.` with the minutes left,
  rounded up, of the stopped seller that comes back first. It appears only when
  the stop is the one thing that keeps that seller away: it quoted the request
  within the price limits, it has an open channel that can pay for this request
  and that lasts longer than the stop, no payment with it is in doubt, and it
  did not fail to deliver a paid answer. Before it says so, the buyer asks once
  more for a seller, and waits up to 10 seconds for one whose last connection is
  still closing. When a seller that is cooling down comes back sooner, its own
  `Retry-After` stays. In any other case the earlier error stays.

An automatic (unpinned) selection can also end as `PAYMENT_SESSION_CLOSED`: a
configured seller's previous channel advanced, its replacement has not settled a
turn yet, and no other configured seller can serve. The answer carries
`gyblos_never_sent: true` and nothing was charged for that request. It is not
retryable for that seller: retrying against it keeps failing until its
replacement channel settles. When another configured seller is available, the
same failure stays the retryable `503 NO_SELLER_CANDIDATES` instead.

A request on a channel the buyer still reuses as open (ADR 0040) can reach a
seller that has just closed it. The seller refuses the opening exchange before
generating; the buyer reports `PAYMENT_SESSION_CLOSED` with
`gyblos_never_sent: true` at once, charges nothing, and does not wait for an
opening proof: the buyer already held the channel as open before this request,
and the refusal came before any generation. When the policy lets this request
open a channel, the buyer waits for that close to be final, asks for a new quote
and answers the same request on a new channel, so the refusal is reported only
when the close cannot be proved.

Free execution loads no payment signer, paid tokenizer or payment RPC and
creates no journal, deposit or settlement. It still reads payment state: unsafe
state or another process's payment lock blocks free calls too, and an unresolved
payment blocks the free calls to its own seller. The buyer never clears or takes
over a lock to run a free call.

The buyer endpoint requires its private bearer token on every request, because
it can spend. Tools use separate [bounded API keys](buyer-api-keys.md). A
completed JSON or SSE reply carries `gyblos_execution` (`free` or `paid`), and
only a paid reply carries `gyblos_payment`. A paid completion without payment
information is never reported as a free success.

A streaming Chat Completions or Messages request that has sent nothing for 240
seconds gets an empty SSE comment, and another after each further 240 seconds of
silence, because Claude Code and OpenCode close a connection that is silent for
300 seconds. It covers every wait: the local queue, a busy seller and a long
tool call, which reaches the client whole at the end. It is not content: it
doesn't renew the request's deadline, count as output or affect the charge. It
commits the 200 status, so a later failure is reported inside the stream, with
its code and message but without the fields that only the JSON error has. The
Responses API never gets the comment, because Codex does not count it: Codex
still waited for the headers after 620 seconds, but it closes an open stream
that has no events for 300. So once a Responses stream has begun, 240 seconds of
silence repeat `response.in_progress`, with its sequence number and the same
rules. Before it begins nothing is sent, and an error keeps its status. The
app's chat and the paid terminal chat do not get it either: they need the full
error body when nothing was sent.

One deadline and one seller-exclusion set cover the whole request. An attempt
proven unsent may move to another seller, even across free and paid. A possible
paid dispatch, visible output, remote refusal or uncertain authorization stops
rerouting. The exception for a possibly sent free prompt is
[safe failover](#when-the-selected-seller-is-busy): a delegated request may move
to another verified free seller after a lost connection or a local read timeout
before visible output. An engine that refuses a request that carries options is
the other one: nothing is charged, and the question goes to the same seller
without them or to another seller, which is free if the first one was
([ADR 0068](adr/0068-signed-request-options.md)). Routing never stores prompts
or answers.

### When the selected seller is busy

The optional `[routing]` table in `config.toml` sets what happens when the
chosen or pinned seller is busy. It doesn't change the initial ranking, and the
buyer reads it at startup:

```toml
[routing]
on_busy = "reroute"
allow_pinned_fallback = false
allow_higher_price_fallback = false
queue_wait_ms = 30000
```

| Key                           | Default   | Meaning                                                             |
| ----------------------------- | --------- | ------------------------------------------------------------------- |
| `on_busy`                     | `reroute` | `reroute` to another seller, `reject` with busy, or `wait` in queue |
| `allow_pinned_fallback`       | `false`   | Let `reroute` replace a pinned seller                               |
| `allow_higher_price_fallback` | `false`   | Let a replacement cost more than the original quote                 |
| `queue_wait_ms`               | `30000`   | Longest `wait`, from 1 to the 180,000 ms request deadline           |

Rerouting rules:

- A replacement's input and output prices must each be no higher than the
  original verified quote, unless `allowHigherPriceFallback` is true or the
  wallet cannot fund the deposit and a dearer seller already holds an open
  channel
  ([ADR 0069](adr/0069-dearer-open-channel-when-the-wallet-is-short.md)). Even
  then, it can't exceed the configured price ceilings or the per-request and
  total budgets. If a promo code lowered that quote, the limit is the price the
  seller lists: a code lowers what is charged, never what the buyer accepts.
  With the default rule, a free request can't become a paid one.
- A seller used while the index does not list it, whose channel cannot cover the
  question, is replaced under the same price limit first. If nobody fits it, a
  dearer seller within the configured limits is used, never instead of a pinned
  seller ([ADR 0053](adr/0053-known-seller-off-the-list.md)).
- With `paid_auto`, the seller of the buyer's newest open channel is asked again
  when it answers busy, or that its catalog just changed: after 250 ms, 750 ms
  and 2 seconds more, within 6 seconds in all. Only then does the question go to
  another seller, which may need a new deposit
  ([ADR 0053](adr/0053-known-seller-off-the-list.md)).
- The same rule applies when a free seller's context cannot hold the
  conversation: selection skips it before anything is sent and looks for a
  replacement under the same price limit, in every `onBusy` mode.
- A busy local seller's active quote is the price reference while it stays
  valid. When the seller is busy with this buyer's own other request and
  `reroute` finds no other seller, or the reference is expired or missing, or a
  pinned seller can't fall back, the request waits for that seller until its own
  cancellation or deadline instead of failing. The same applies when the seller
  answers busy at the price query or before anything is sent, because it serves
  other buyers or its expired channel is being returned. When this buyer's own
  request ends, the seller goes to the request that has waited for it the
  longest. If no other seller that may answer is free, the request asks again,
  whether or not it names a seller: after 250 ms at first, then after pauses
  that grow to 2 seconds, each a little shorter at random. It stops when a
  seller can answer, when it is cancelled, or 20 seconds before its 180-second
  deadline, the time kept for the answer. While it waits, nothing is sent and no
  channel opens. The terminal chat says once per question that the seller is
  busy. `reject` ends at once. `wait` waits `queue_wait_ms` for a price and, if
  the selected seller is still busy, up to `queue_wait_ms` more in its queue, so
  almost twice that value in total.
- When this buyer reached a seller's requests per minute
  ([seller limits](configuration.md#seller-limits)), the seller says how long is
  left, at most one minute. The buyer records no failure and does not rest the
  seller. It uses another seller that may answer; without one, it waits that
  time and asks again in the same request, up to 20 seconds before its
  180-second deadline. `wait` does the same whatever `queue_wait_ms` is, because
  the time is known. `reject` ends at once with `SELLER_RATE_LIMITED`. An
  earlier seller closes the connection without a reason: the buyer asks once
  more, and then waits only if it sent that seller 30 requests in the last
  minute. Otherwise it treats the close as a failure.
- A seller that needs a deposit the wallet can't cover is no alternative to a
  busy seller that already holds the buyer's channel: the request waits for the
  busy one.
- For ten minutes after making an opening that was proved never created, a buyer
  does not wait for that seller when it says that it is busy: it may still hold
  that opening. With no other seller, the request ends at once and is marked
  never sent. `onBusy = "wait"` still waits.
- Every alternative passes fresh identity, replay, model, reasoning, network,
  asset and quote checks.
- A possible paid dispatch that is not proven at zero ends rerouting. A question
  cut, or left unanswered by the seller's engine, and proven at zero is asked
  again to the same seller
  ([ADR 0070](adr/0070-ask-again-when-a-question-is-cut-unread.md),
  [ADR 0074](adr/0074-ask-again-when-the-sellers-provider-fails.md)), and one
  refused for an option, also proven at zero, can be asked again without it or
  go to another seller ([ADR 0068](adr/0068-signed-request-options.md)). A
  remote refusal for another reason or any visible output also ends the request,
  except a seller that answers busy before it starts a free answer: its last
  place was taken after the price. Under safe failover, that question goes to
  another seller or waits its turn again, with a new price each time. It reaches
  three sellers at most and ends as busy after losing its place nine times. A
  question paid with the welcome credit waits the same way, always for the
  seller of that credit. Under safe failover, a delegated request to a verified
  free offer can move to another verified free seller after a lost connection or
  local read timeout before output, up to two resends within its deadline.
- A free question that the seller didn't take goes back to waiting for its turn,
  on that seller or another: the connection failed before the question was sent,
  or the seller had every place taken and closed it saying that it is busy. It
  stops after nine such failures. An earlier seller closes without a reason: if
  the question was already sent, the buyer then asks only other sellers.

A healthy request on seller A doesn't block seller B, and neither does an
uncertain one: only new requests to A stop, and a request that waited for A
looks for another seller. Settlement and reconciliation refuse while requests
are active.

### Questions in line

A coding agent can send several questions at once. By default, two run at a time
on different sellers. The rest wait in the local buyer.

- One API key normally holds up to 16 questions, running or waiting, and the
  buyer up to 32 in total. With a verified experimental window of N above 16, a
  key can hold N and the buyer N + 16. At most 500 turns run at once. Extra
  arrivals receive HTTP 429 `FREE_BUYER_BUSY`.
- The body budget stays at 32 MiB per key and 64 MiB overall. A request without
  a declared length reserves the full 2 MiB request allowance. This bounds input
  bytes, excluding runtime overhead and model output.
- A smaller window drains existing work. New turns wait until active work falls
  below the new width. The scheduler rechecks on arrivals and completions.
- The keys take turns, so a key with one question does not wait behind all the
  questions of another key.
- The time in line, and the time waiting for a seller that serves another
  question of this buyer, is not taken from the 180 seconds of the answer, which
  start again after the wait.
- All the waits of one question share ten minutes: the line, the wait for this
  buyer's own questions, and the waits for a busy seller or for its requests per
  minute. After ten minutes in line the question ends with HTTP 504 and
  `gyblos_never_sent: true`. A stream that already got the waiting comment has
  status 200, so it ends with an error event without that field. A wait for a
  seller that does not fit in what is left is not started, and the question ends
  with the reason of that seller.
- When a question does not fit in what its API key has left, and the missing
  part is reserved by other questions of that key that are running, it goes back
  to the line until one of them ends. It never waits for a reservation under
  review. When its cost is known and it would not fit without those reservations
  either, it is refused at once; when the cost is not known yet, it can wait for
  them first and be refused after. The key never spends more than its limit.
- A question that is cancelled leaves the line at once and is never sent.
- With `on_busy = "wait"` or `"reject"`, only the line works this way: at a
  seller that serves another question of this buyer, `wait` keeps its
  `queue_wait_ms` and `reject` ends at once. A question paid with the welcome
  credit waits for its seller within the time of its answer, and ends at once,
  unsent, when other questions hold everything its key has left.

The desktop app ends its own questions after 180 seconds, also in line.

### Waiting for the selected seller

`onBusy: "wait"` keeps a request with its selected seller while that seller is
busy:

- It admits at most one waiter per seller, within the buyer's two-request total.
  Two running calls leave no queue slot; one running call on A can have one
  waiter. Waiting adds no HTTP, Iroh, engine or financial capacity.
- A waiter holds no connection and no new reservation. The queue, including its
  input, lives only in memory and is never restored or replayed after a restart.
- The wait ends on disconnect, cancellation, uncertainty, shutdown or
  `queue_wait_ms`, whichever comes first; the caller's own deadline can end it
  sooner. Waiters are served first-in, first-out.
- After admission the buyer gets a fresh quote from the same seller and repeats
  identity, freshness, model, reasoning and budget checks. The original quote's
  prices still bound it unless higher prices are allowed. No deposit or request
  authorization starts while the request is queued.
- If the seller stays busy, control-only polls share the original wait deadline.
  A possible paid send ends the call, except for a question proven at zero. For
  a delegated request sent to a verified free offer, safe failover can retry a
  lost connection or a local read timeout before any visible output. A seller
  explicitly pinned by the operator remains pinned.

## Concurrent block sessions

The experimental `session/7` profile shares one deposit across independent
requests to one seller. A seller still sets its generation capacity. No change
to the client's queue grants another slot on the seller. The CLI and desktop
buyer can wait in the opening queue when the negotiated window is already full.
Calls to one seller keep arrival order. The shared waiting limit is 128 or the
proposed width minus one, whichever is larger, up to 499. Dispatch requires a
matching window, a valid quote, credit and admission. Cancellation removes one
waiter. The earlier of quote expiration and the opening timeout ends the wait.
The lower-level pool returns busy on a full warm window unless its caller
enables queuing.

Each request has its own maximum and its own verified prefix. The channel signs
cumulative amounts. For a local cancellation before execution, release only a
freshly acquired, unsent reservation. If a seller rejects the request before
delivering output, an authenticated snapshot with no reservations can prove
release. If other requests still have holds, check the specific request. For a
broken stream, mere absence cannot distinguish a release from an execution still
in transit. Require proof for that execution, keep uncertain funds committed and
leave other requests alone. Never dispatch the prompt again to resolve a
payment.

When the last signature is pending, check whether the seller accepted it.
Recover an ordinary signed prefix or a lost acknowledgment with the identical
authorization. Never send a sealed terminal authorization withheld from the
seller before the interruption. Close on the accepted amount and verify the
refund independently. In a shared channel, the prior total includes all the
other requests. The request supplying the last signed delta may have received
its previous block before several of its siblings. See the
[recovery decision](adr/0097-window-request-recovery.md).

## Lifecycle

1. **Prepare.** The buyer sends its full terms to the seller, which confirms it
   supports the session and agrees to every field (deposit, expiry, withdrawal
   grace, treasury, fee). A mismatch fails before any opening signature. The
   reply performs no financial operation.
2. **Open.** The buyer persists the opening hints and salt, then signs one
   capped deposit with a zero voucher; nothing is charged in advance. The buyer
   signs the session terms into the opening memo: both wallets and NodeIds,
   network, asset, payout, fee payer, authorizer, fee split, deposit and expiry.
   The seller checks the quote once, before it reads the chain for the new
   channel. If the quote ends during those reads, the channel still opens and
   the buyer asks for a new quote on it. A seller opens a new buyer's channel
   also while it answers another buyer. Openings use at most half of the
   seller's places, one per buyer, and it takes no deposit while its model has
   failed or has no valid check. When the seller answers busy or closes the
   connection, the buyer hands over the same signed deposit again, after half a
   second at first and every two seconds later, until the quote ends, and then
   looks for it on chain. If that question was stopped or lost the seller, the
   next one hands over the same signed deposit in that same way, which cannot
   pay twice, and looks for it on chain at the same time. When the chain shows
   the deposit, it gives the seller 5 more seconds (`openingProbeMs`) to confirm
   and goes on without that answer. A question waits like this
   `maxOpeningConfirmMs` at most. After one full wait, later ones hand nothing
   over, check the chain once and, while it does not show the deposit, are never
   sent.
3. **Reserve.** For each request the seller verifies the funded channel and
   reserves the request's ceiling. Request identifiers are single-use. On a
   sequential channel a single request holds the slot. On a negotiated
   [concurrent channel](#concurrent-block-sessions), every additional request
   needs a free slot and enough unreserved deposit for its own ceiling.
4. **Execute and bill.** The seller measures delivered usage through the common
   execution lifecycle and saves a bill with the charge and the new cumulative
   total.
5. **Approve.** The buyer verifies the usage and prices, persists the approved
   bill, then signs the cumulative voucher. The seller verifies and persists the
   voucher before it acknowledges, also while it answers another buyer.
   Sequential mode waits for that acknowledgement before the next request. A
   negotiated window can already have other generations in flight. A lost
   acknowledgement resends the same approval, never the prompt. The buyer
   delivers an answer that it checked and signed even when the acknowledgement
   does not arrive: the payment stays pending with that seller only. In an
   answer charged in parts this covers every part except a sealed last one,
   whose text the buyer never got.
6. **Close.** Admissions freeze at the highest accepted voucher. The seller's
   fee payer submits the cooperative refund, or seals a buyer-forced closing
   channel within its grace, and the unused deposit returns to the buyer. Both
   sides confirm the resulting transaction and amounts independently before they
   mark the journal closed.

Closing can take several transactions; answers themselves need none.

## What closes a channel

Time passing never runs a transaction by itself. Normal closure uses the highest
voucher the seller already accepted; it asks for no new buyer signature. A buyer
that asks for the close first sends the approval the seller has not
acknowledged, if there is one. The seller's authorizer signs the close and its
fee payer pays for it. The reasons are in
[ADR 0054](adr/0054-seller-turn-covers-the-answer.md).

| Trigger                                                        | Actor and result                                                                                                                                                                                                                                         |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Buyer requests close (`/settle`)                               | The seller authorizes and submits finalization. Active executions finish first.                                                                                                                                                                          |
| A new seller's opening needs the balance                       | The buyer asks the seller to close idle channels, least recently used first, only as many as the opening needs (see Multiple sellers). The seller being opened is never closed.                                                                          |
| Buyer closes one channel (`gyblos buyer channels close`)       | The seller settles that channel only. If it does not answer, the buyer requests the close on chain for that channel, and a running buyer distributes it after the grace.                                                                                 |
| Terms expire                                                   | The online seller worker finalizes the latest accepted total. It never closes an unused channel that its own deposit did not open. If both parties are offline, nothing is submitted until one returns.                                                  |
| A running buyer finds a channel expired                        | It checks for a seller close and credits a verified refund. After ten minutes past expiry, if still open, the buyer starts withdrawal and pays the fees.                                                                                                 |
| A question to a seller whose channel ended or is closing       | The buyer reads the settlement or asks the seller to close, waits until it is final, and answers the question on a new channel.                                                                                                                          |
| Deposit is fully approved                                      | The seller worker finalizes; the refund is zero, unless a top-up is in progress.                                                                                                                                                                         |
| One hour idle with no request ever reserved                    | The seller closes the unused channel and verifies the full refund.                                                                                                                                                                                       |
| Ten minutes idle after every request was released              | The seller closes the channel and verifies the full refund.                                                                                                                                                                                              |
| Ten minutes idle with at least 10,000 atomic units accrued     | The seller worker finalizes. The threshold is a soft default, not an extra charge.                                                                                                                                                                       |
| A new buyer arrives and every slot is taken                    | The seller closes the channel that has been quiet longest, ten minutes at least, whatever it accrued: one at a time and at most 16 in any 60 minutes.                                                                                                    |
| Interrupted or unsigned work becomes idle                      | The seller finalizes the previous accepted total, even below the threshold. A runtime lease stops a live generation from counting as abandoned.                                                                                                          |
| Retained request limit reached with no active or unsigned work | The seller finalizes before the record outgrows its bound.                                                                                                                                                                                               |
| Buyer forces a close on chain                                  | The buyer signs and pays that transaction. An online seller can still claim during the grace, 900 seconds by default. After it, the seller finishes the channel itself, without waiting for the buyer.                                                   |
| Recovery after a crash                                         | The seller resumes its saved finalization. The buyer can resend original messages, or seal and distribute after the grace if the seller is gone, paying its own fees.                                                                                    |
| An opening expired and was proved never created                | No settlement and no refund: the unfunded reservation is released.                                                                                                                                                                                       |
| A seller's stored opening can no longer land                   | The seller proves the deposit absent, or that another deposit opened the channel, and frees its place, normally within 30 seconds of the signature expiring and its own send ending, or about ten minutes after the opening when it restarted meanwhile. |

The defaults (10-minute idle, one-hour idle for a channel with no request ever
reserved, 10,000-unit threshold, 15-second worker tick) live in
`BATCH_SESSION_DEFAULTS` in `packages/config/src/batch-session.ts`. The quiet
time and the limit of the close for a new buyer live in `SELLER_IDLE_PLACE` in
the same file; they are not settings
([ADR 0088](adr/0088-full-seller-closes-a-quiet-channel.md)). The threshold is
not a measured break-even point or a minimum charge. Explicit closure, an
exhausted deposit, the request-record bound, expiry, a buyer-forced close and an
abandoned unsigned response all bypass it. The seller pays normal finalization
fees and fronts rent from its fee payer. A channel that finishes more than its
open-slot window after it opened returns that rent in the same transaction. One
that finishes inside the window keeps it until a later reclaim sweep returns it
to the fee payer.

The channel's finalized account decides that a close is needed, that it finished
and for how much ([ADR 0085](adr/0085-channel-close-from-account-state.md)). A
deposit above the agreed one is accepted and its excess returns to the buyer; a
smaller one is refused.

For a deposit D and a verified gross charge C, the buyer receives D − C. The
payout address and the Gyblos treasury share C with the fee split frozen at
opening ([Protocol fee](payments.md#protocol-fee)).

The [buyer reconciliation job](channel-reconcile.md) checks pending openings,
idle or expired channels and requested closes at startup and on a minute timer.
It rotates through eligible sellers with a per-pass limit and backs off after
inconclusive reads. A verified full return on a prepared channel lets the next
authorized question open a new channel under the automatic policy. A live
request prevents automatic closure. Ten minutes after expiry the buyer can start
withdrawal for an interrupted payment if the catalog and the sole pending
journal request agree. Spending stays blocked until verified settlement. Other
sellers can continue while one channel is checked.

A requested close continues even before expiry. Each check can advance one
withdrawal step (request close, wait out the grace, distribute). The buyer
resumes an interrupted close on its next run.

Shutting down the buyer or seller, an HTTP disconnect or switching from seller A
to B doesn't close a channel by itself. A seller that stays offline through the
whole forced-close grace can lose signed earnings it never claimed.

`gyblos buyer channels [--json]` lists every channel in the buyer pool with its
seller, used and deposit amounts, end time, state, what returns to the wallet
and whether the deposit is still pending
([command line](https://docs.gyblos.com/en/buyers/command-line#channels)).
`listBuyerChannels` in `@gyblos/node/buyer-channels` owns the listing, so the
desktop app can reuse it. It reads the pool catalog and child journals through
`inspectBatchPool`, without taking the pool or channel locks, so it works with
the buyer running or stopped. The state is derived, never stored: an uncertain
row is `uncertain` with an unknown return; a closing channel, or an open one
more than `expiredWithdrawAfterMs` past its expiry, is `returning`; an open one
past expiry is `expired`; one within `BUYER_CHANNEL_LISTING.expiringMs` (10
minutes) of expiry is `expiring`; an open one whose recharge was sent and is not
seen final yet is `recharging`, until the buyer sees on the chain that it is
final or that it was lost, also after a restart. The buyer checks when it starts
and while it runs, less often after each check without a result, so the state
stays while the buyer is stopped. Rows that never funded a channel (proved not
created, released or empty) are left out unless uncertain. `refundSettled` is
true while a channel is closing and the seller already settled it, so its refund
is in the wallet but not final yet; the desktop does not count it as held.

`gyblos buyer channels close <seller id prefix> [--yes] [--json]` ends one
channel on purpose
([command line](https://docs.gyblos.com/en/buyers/command-line#close-channel)).
Before it acts it prints how a close works, with the forced-close grace in
minutes taken from the channel's `withdrawDelaySeconds` (also in each
`listBuyerChannels` row and the `--json` listing), and it ends with a link to
the
[public explanation](https://docs.gyblos.com/en/buyers/payment-channel-settings#close-a-channel)
of why a forced close waits. The prefix must be hex, in either case, and match
exactly one listed row. A closed row only reports its return. Otherwise, also
for an opening or an uncertain row, the command starts its own buyer, so it
takes the buyer-home runtime lock and is refused while another buyer runs, and
calls `closeChannel(sellerNodeId, signal)`. That pool operation runs as
maintenance: it is refused with `PAYMENT_SESSION_BUSY` while any request is in
flight, refuses a seller with no channel row with `PAYMENT_SESSION_INVALID`, a
row whose opening is still pending after a check on chain with
`PAYMENT_SESSION_OPENING_PENDING`, and an uncertain, owned or pending row with
`PAYMENT_SESSION_UNVERIFIED`, the same rows the expiry check skips. When only a
signature is pending, or an answer was cut on a channel that already charged
something, it first settles that request with the seller, so the row closes once
the seller takes it. While the seller refuses it, `gyblos buyer withdraw` closes
the channel on chain and returns the deposit. `closeChannel` then asks that
seller to settle through the same path as `/settle`. Only this call, from
`gyblos buyer channels close` or the host's `closeChannel`, lets its CLOSE
request wait `closeMs` (the seller's five operation steps plus a margin, in
`BATCH_SESSION_DEFAULTS`) and adds the buyer's own `operationMs` observation.
While the seller says that it is busy, the buyer asks again within that time,
after half a second at first and every two seconds later, so only an unreachable
or refusing seller falls back early. Every other CLOSE, including the one a
renewal sends for the previous channel, still gives up at `operationMs`. A
verified settlement frees the pool row as `/settle` does and returns
`{ channelId, settlement: { chargedAtomic, refundedAtomic } }`; `refundedAtomic`
is null when the chain no longer shows the refund, and `refundLost` is then
`true` only when the closing transaction proves that the whole deposit left the
channel, nothing reached the buyer and the buyer had no USDC account. A channel
account that is still there and shows an earlier withdrawal by the buyer never
counts as lost. When the seller answers with an error although the chain shows
the channel closed, the call waits for that close and returns its settlement.
When the seller does not answer it returns `{ channelId }` with no settlement
and the row stays as it was; the command then stops its buyer and runs the
single-channel withdrawal (`buyerChannelWithdraw`, the desktop Recover path) for
that channel, asking first on mainnet unless `--yes`. A requested close exits 2
and names the remaining grace; a running buyer then finishes it automatically
(see above), and `gyblos buyer withdraw` with the buyer stopped also does. The
running buyer exposes the same `closeChannel` on its host, refused while the
buyer's router has an active request, so the desktop app can reuse it. If the
command's own buyer cannot start, nothing is closed and the refusal points to
`gyblos buyer withdraw`; a failure to stop that buyer afterwards keeps the close
result and records a diagnostic ([diagnostics](diagnostics.md#coverage)).

## Failure and persistence boundaries

- Journals are private (0700 directories, 0600 files), size-bounded, atomically
  replaced and process-locked in the role's payment directory. They hold the SDK
  pending operations and the highest voucher, never prompts, answers or keys.
- The seller rejects unknown SDK fields, oversized openings (8 KiB) and an
  invalid initial buyer proof before it persists a remote opening.
- A failed write poisons that journal handle; an ambiguous state is never
  cleared to proceed.
- On a concurrent block channel, each peer can persist up to 16 adjacent initial
  holds in one atomic replacement. No timer delays a lone request. Each request
  still has its own identity, capacity check and budget. Seller verification can
  overlap, but admission follows arrival order and rechecks chain freshness.
  Nothing can begin generation on an unpublished grant. A checkpoint, release or
  other control operation ends the group. The five steps from checkpoint through
  acknowledgment remain individually durable. After interruption, reconcile the
  complete journal before reusing held capacity. A reservation by itself never
  authorizes a charge.
- Within the next group of ready checkpoints, the seller serves at most two
  first prefixes before the oldest waiting continuation. Each class stays in
  arrival order. An active exchange runs to acknowledgment or failure. Each
  prefix uses the latest channel total when it acquires the writer.
- Large open block windows can use the
  [compressed snapshot format](adr/0096-bounded-window-snapshots.md). The
  uncompressed state and the file must each fit the existing 512 KiB limit.
  Upgrade before reading such a journal. Close and verify the channel with a
  compatible binary before downgrading. Do not unpack, replace or clear a
  private journal by hand.
- If the buyer vanishes before approving the final response, the seller can
  collect only the previous signed total: the exposure is one request, or one
  intermediate block with block checkpoints, since the final block is paid
  before it is revealed.
- A remote status is metadata. A remote close reply becomes proof only after the
  buyer's own chain observation.
- Every buyer startup mode (free, single session and multi-seller) first takes
  the same buyer-home ownership guard. Only one application may own a buyer
  home; running an older binary on the same financial state is unsupported.
- These protections need the seller worker online within the withdrawal grace.
  They don't cover long simultaneous outages or a restored old backup.

Recovery steps, including `pnpm buyer:withdraw:paid` for session channels, are
in [recovery.md](recovery.md#reusable-batch-recovery).

## Upgrading and downgrading

Keep both peers on the same release, and never delete a journal or lock to
downgrade.

- Beta.12 removed per-request payment. A beta.11 seller accepts no new channels
  unless a buyer allowlist is set, so a paid seller must update before beta.12
  buyers can pay it. Beta.12 neither settles a beta.11 seller's per-request
  claims nor withdraws a beta.11 buyer's per-request funds: settle or withdraw
  them with beta.11 before updating.

- `total_deposit_usdc` is retired: every buyer keeps a channel per seller and
  routes across sellers, bounded by the wallet balance, the continue limit and
  `max_channels`. The command-line buyer refuses to start while its
  `config.toml` still sets `total_deposit_usdc`; remove the line, or run any
  buyer settings command, which rewrites the file without it (raise
  `continue_budget_usdc` if the old total was higher), and start it again. The
  desktop app removes the line by itself when it starts the buyer.
- The continue limit counts the live amount instead of lifetime spending. The
  catalog and journal formats are unchanged; upgrading only frees room, because
  closed channels whose refund is credited stop counting. After the buyer frees
  a catalog row for another seller, an older release can't verify that seller's
  journal if the seller comes back: don't downgrade a buyer after it freed a
  row.

- `qwen4-35b-a3b` joined the catalog with a pinned tokenizer, so its offers
  change from declared usage to the recount. Before updating a seller that
  offers it, set `reasoning = ["off"]` on that offer and remove `custom = true`
  after the update. The new release then needs
  `gyblos tokenizer --model qwen4-35b-a3b`, which the earlier release can't run.
  Without the tokenizer the whole seller does not start, its other offers
  included.
  - npm: run the command right after updating and start the seller again.
  - `install.sh`: the update stops at `doctor` with `TOKENIZER_UNAVAILABLE` and
    keeps the earlier release in place. Run the command with the new release,
    `<seller home>/app/gyblos-<version>-<target>/bin/gyblos`, and the same
    `GYBLOS_HOME`, then update again.
  - Docker: the update stops at the same check. In the seller folder, run
    `docker compose run --rm seller tokenizer --model qwen4-35b-a3b`, then
    update again.

  Buyers and sellers on different releases refuse each other's paid quotes for
  this model before payment.

- Long requests (above 128 output tokens or 64 KiB of input) need an updated
  seller. Update sellers first: an older seller refuses the long-request PREPARE
  before any deposit, and the buyer tries another seller or explains the refusal
  ([long requests](#long-requests)).
- A renewed buyer journal uses private journal version 3. Versions 1 and 2 stay
  readable and keep their format until renewal; older binaries can't read a
  renewed journal.
- The single-slot journal of beta.17 or earlier (`batch-session-v1.json`)
  becomes a renewed journal when its seller gets a new channel. Beta.19 can keep
  using that channel, with the limits that this list gives for any renewed
  journal. Beta.17 can't use its own file again once a later release answered a
  question with it, with or without a new channel: it refuses the `config.toml`
  of the later release, and it refuses every paid question unsent. No money is
  lost: update again to use the channel or to recover its deposit.
- A retired channel stays in the journal history with a `retired` marker,
  including while buyer recovery records its close and final settlement there.
  The journal remains version 3. Binaries without retirement refuse to read that
  journal: don't downgrade a buyer after it retired a channel. Binaries that
  know about retirement but predate retired-generation recovery also refuse the
  journal once withdrawal has recorded progress in a retired entry: don't
  downgrade after running withdrawal.
- Block checkpoints use a private record version 2. A checkpoint-capable channel
  records its empty block state from opening even when its first request is
  whole-response, preserving that capability across restart. Resolve any pending
  version 1 record before upgrading, and don't downgrade while a version 2
  session is active. The record stores hashes, usage and financial metadata
  only.
- Block checkpoints moved from `gyblos/session/5` to `gyblos/session/6`, which
  seals the final block. The two versions don't interoperate: update sellers
  first, then buyers. Until both sides of an open block channel run version 6,
  it can't execute, close or recover cooperatively; the seller keeps its highest
  accepted voucher meanwhile.
- A seller or buyer journal that released a failed or cancelled request keeps
  that request's identifier and digest in `releasedRequests`, so the identifier
  stays single-use and both sides count the same requests. The 32 newest are
  kept once the journal folds. Binaries without that field refuse the journal:
  don't downgrade after such a release.
- The experimental concurrent channel can retain `folded.points` for recent
  completed requests. An older reader cannot open that journal. Reconcile and
  retire the generation before downgrading and check retained generations too.
  Never delete journal fields to force a downgrade. Missing points leave the
  request reference unresolved. Sequential journals keep their original format.
- A journal that folded its questions, on either side, has `folded` or `archive`
  fields since beta.20. Beta.19 and earlier refuse that journal: don't downgrade
  a buyer or a seller after that. Journals of earlier releases stay readable. A
  channel folds after its first 128 questions. An earlier release changes
  nothing in a folded journal: its buyer answers `PAYMENT_SESSION_UNAVAILABLE`
  and cannot list or withdraw the channel, and its seller does not start. Update
  that side again to use the channel or to recover its deposit.
- A seller drops a closed channel from its index also when it ends with an
  answer that was never paid. Beta.19 and earlier do not start with such a
  journal outside the index: don't downgrade a seller after that.
- A buyer or a seller that settled a channel with beta.20 does not go back to
  beta.19 or earlier.
- A channel that its owner closed by hand has a mark in the buyer journal since
  beta.20, until a later question is answered on it. A channel closed with an
  earlier release has none, so an API key without a continue limit can open a
  new one with that seller. An earlier release can read a journal with the mark.
- A receipt with a cache count or a cache rate stays in the receipts journal of
  its side, `receipts/receipts-v1.json` in the buyer or seller home. Beta.20
  refuses that file with `RECEIPT_STORAGE_UNAVAILABLE`: it still answers and
  pays, but it stores and uploads no receipts. To go back to beta.20, stop that
  side, move `receipts-v1.json` out of the folder and keep it. Leave the
  `payments` folder as it is. Also remove `cached_input_per_mtok` from the
  seller's `config.toml` and `cached_input_usdc_per_mtok` from the buyer's:
  beta.20 refuses a file that has them.
- The journal of a topped-up channel, on either side, keeps the confirmed total
  and how many attempts it made in `topUps`; the buyer's also keeps the signed
  top-up until it is settled. Binaries without that field refuse the journal:
  don't downgrade a seller or a buyer after a top-up attempt.

## Wire and code

- Wire: the session channel is ALPN `gyblos/session/4`, and block checkpoints
  use `gyblos/session/6`. One bidirectional stream carries one request and
  reply; the operations are `prepare`, `open`, `execute`, `approve`, `snapshot`
  and `close`. The stop notice uses `gyblos/session-stop/1` and a deposit top-up
  `gyblos/session-top-up/1`, each on its own connection. The
  [wire specification](../packages/protocol/SPEC.md) owns the formats.
- Admission: endpoint connection and rate limits and request quotas apply before
  the session's own one-call budget. A new paid connection replaces the same
  buyer's earlier one when it sends its first request and the earlier one has no
  request in progress, or only the request that buyer stopped
  ([ADR 0078](adr/0078-a-connection-takes-over-with-its-first-request.md)). The
  seller's worker belongs to the financial service, not the connection, so
  closing the buyer's connection doesn't stop settlement.
- Trust: hosts supply identity, catalog, request and budget verification and
  finalized-chain observers as trusted ports, never as callbacks from discovery.
  They verify the RPC genesis before providing chain signers. Mainnet terms are
  accepted only in mainnet USDC and with a deposit of at most 1 USDC
  (`MAINNET_PILOT_MAX_USDC_ATOMIC`), checked by buyer and seller alike when the
  session terms are parsed.
- Code:
  [Reusable payment session composition](architecture.md#reusable-payment-session-composition)
  lists the owning modules.

Set `session_window` in the seller's `[limits]` only after checking its
generation capacity. The
[experimental block window](adr/0108-interleaved-block-approvals.md) is off by
default. A willing buyer requests `session_window_v1` on an eligible paid offer.
The seller can confirm that option and sign `blockWindow` for a recounted
answer. Without both fields, new channels use their ordinary profile. The
endpoint keeps supporting whole answers and sequential blocks. The CLI, desktop
and a managed buyer use the same signed terms. A channel keeps its original
profile across reconnects. Drain and reconcile channels before changing the
configured window. The signed width is a capacity limit. A buyer can share up to
500 requests subject to the negotiated width, seller capacity, transport limits,
key allowance and channel collateral. Automatic top-ups are disabled on that
channel. The standard seller configuration keeps sequential sessions. A restart
retains signed amounts, retries only durable vouchers and never repeats a
prompt. Unknown outcomes stay blocked for that seller until reconciled.

The permission ledger keeps its format, its 32-key limit and its 256 KiB byte
ceiling. It reserves room for execution digests before admitting new work.
Pending reservations are limited independently to 500 per key and 532 overall,
including unresolved work. A long request identifier can exhaust the byte budget
earlier. Before downgrading to a version that accepts only 32 pending
reservations, drain work and reconcile unresolved reservations. Never remove or
reset the ledger to force a downgrade.

Not provided in the standard configuration: concurrent requests inside one
channel, automatic rotation, rollback defense for a restored journal, and
validation on a live network or the deployed program.

## Related

- [Payments](payments.md)
- [Recovery and reconciliation](recovery.md)
- [Known limitations](limitations.md)
- [Bounded buyer API keys](buyer-api-keys.md)
