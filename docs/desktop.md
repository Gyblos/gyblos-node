# Desktop app

`apps/desktop` is the Gyblos desktop app: an Electron buyer for macOS and Linux.
It chats with network sellers through a local buyer, manages
[buyer API keys](buyer-api-keys.md) for coding agents, and keeps a protected
local wallet. This page is for developers working on the app. The public
[desktop app guide](https://docs.gyblos.com/en/buyers/desktop-app) covers
download, first launch and everyday use, and
[apps/desktop/DESIGN.md](../apps/desktop/DESIGN.md) owns the visual system.

The app is experimental. It pays on Solana devnet (**Testnet**) or Solana
mainnet (**Mainnet**), chosen in the title bar when **Settings → Developer
mode** is on. Release packages are signed once the signing accounts are set up
([desktop-signing.md](desktop-signing.md)); until then they are unsigned.

## Desktop sign-in

The main process waits for a verified [buyer session](buyer-auth.md) before
registering chat, API key or inference services. Each network uses its own
node-bound proof and both require the same GitHub account. Local sign-out
suspends both network sessions. The CLI keeps its own profile. The renderer
receives a device code and numeric account ID but never the device token, access
token or refresh token.

Choose **Continue with GitHub**, then **Copy** and **Open GitHub**. The host
copies only its current device code and opens the fixed GitHub device page on
request. Enter the code on GitHub and confirm the first profile link. Cancel to
stay signed out. Settings supports signing out here or everywhere. Desktop
restarts to shut down the local services after sign-out or loss of access.
Signing in does not claim signup credits. This controls Desktop startup
independently of seller enforcement.

When signed out, choose **Help → Recover funds and close channels** and select
Mainnet or Testnet. This mode keeps local wallet protection in place and allows
encrypted backup, restore and channel closure. The recovery worker denies
inference. Chat, private key export and API key handlers remain unregistered.
**Back to sign-in** restarts Desktop. A damaged profile on the other network
blocks sign-in but not this recovery; each new sign-in attempt reads it again.

## Screens

| Screen         | What it does                                                                                               |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| API keys       | First screen: create a key, its base URLs, usage and limits ([buyer API keys](buyer-api-keys.md))          |
| Connect agents | Adds a key to OpenCode, Codex, Pi or Claude Code, or shows the manual steps                                |
| Models         | Searchable model list with filters, favorites, comparison and a network check against the discovery index  |
| Usage          | Chat usage history by chat or by model; pick 24h, 7d, 30d or All                                           |
| Billing        | Overview and wallet access, payment channels, payment history and spending limits                          |
| Ways to use    | Compares the desktop app and the CLI: what you install, who holds the money, fee                           |
| Chat           | Saved conversations and drafts; the composer picks model, thinking, tools and payment method               |
| Plugins        | Web tools; unavailable services show as unavailable                                                        |
| Settings       | Appearance, payment channels, the buyer promo code, Developer mode, the design-system preview and versions |

**Quick actions** (the sidebar's magnifier, ⌘K or Ctrl+K) finds a screen, a
model or a saved chat. The sidebar keeps **Create API key** and the welcome
credit at its foot, and shows saved chats only while Chat is open.

Holding Enter acts once: the window drops the repeated presses
(`ignoreHeldEnter`), so an Enter that closes a dialog or opens a menu never also
sends the draft or picks a paid offer. Shift+Enter still repeats new lines in
the message box.

With open discovery and no pinned or configured seller, any free model in the
list can be chosen: the question names that model and variant, and only a free
seller can answer it. A buyer with a pinned or configured seller sends free
questions only to the model of its profile, and the composer says so.

A free choice never becomes a paid one by itself. If the free offer of a model
leaves while its sellers window or the model menu is open, **Cheapest** stops
being a choice there and says "The free offer is gone", and the model's row
opens its sellers instead of picking the paid offer (`seller-pick.ts`). The
window keeps the choice and that memory if the list of offers is empty for a
moment.

The status bar shows **Update to** when the latest GitHub release is newer than
the app and includes a build for this platform. Pressing it opens a small window
that downloads the update with a progress bar. **Restart app** then installs it
and reopens Gyblos. The archive must match the release's `.sha256` file, and on
macOS the new bundle must carry the Developer ID team `4C8PN44PYA` and pass
Gatekeeper before it replaces `/Applications/Gyblos.app`. Nothing is installed
without that press. On macOS, Gyblos must run from `/Applications` and that
folder must be writable by the account; otherwise the window explains the manual
step. Other platforms open the release page until their in-app install lands
([Network contact](#network-contact)); see
[ADR 0008](adr/0008-desktop-in-app-updates.md).

The status bar's GitHub icon, **Report a bug on GitHub**, asks the main process
through `desktop:report-bug` to open the repository's bug form with
`template=bug_report.yml` and `revision=Gyblos desktop <version>`. The renderer
never passes a URL: main builds it from `app.getVersion()`. Explorer and docs
links in the app go through `desktop:open-link` the same way, with a link kind
and a validated seller node id or wallet address (`links/handlers.ts`); main
adds the app's current network to Explorer links as `?network=devnet` or
`?network=mainnet`.

**Billing → Channels** lists the buyer's pool from `desktop:channels-list`
(`channels-model.ts`), polling every 10 seconds; returned channels hide 24 hours
after their recorded close time. The model column shows the models the buyer's
paid requests used on that channel, most recent first, with **+N** for more and
every name on hover, or "—". The buyer records them after each paid pool request
in `channel-usage-v1.json` beside the channel's journal under
`batch-channels/<nodeId>` (`@gyblos/node/buyer-channel-usage`), never in the
payment journal or catalog; the file holds the channel id, at most 8 distinct
model ids and `closedAt`, the time a channel listing first saw the channel
closed, and starts over for a new channel. A returning channel shows **Needs
SOL** when the wallet holds less than the signature fees the return still needs:
two, or one once the wallet withdraw was requested (the recovery intent's
`requested` flag); the buyer itself only records a withdraw failure as a
diagnostic, so this state is derived from the wallet's SOL. **Close** sends
`desktop:channels-close` with the seller node id: main asks the running buyer
utility process to close the channel (`close-channel`) and waits up to the
buyer's close window plus one operation (`CHANNEL_CLOSE_LIMITS.replyMs`, derived
from `BATCH_SESSION_DEFAULTS`). When the seller doesn't answer it starts the
same on-chain withdraw as recovery, also for a no-settlement reply that arrives
after main stopped waiting, and only for the listed channel id. A close in
progress counts as busy, so a settings or payer change waits for it. A refused
close names its reason: a request in flight, an uncertain payment, a channel
still opening, no open channel, or a stopped buyer. **Try again** on a Needs SOL
row sends `desktop:channels-retry`, which runs that withdraw now unless the
recovery intent is waiting for its ready time; it keeps the intent's signature
and request.

**Billing → Overview** reads the same list (one `useChannels` poll in
`Payments.tsx`, shared with the Channels tab and running only while Overview or
Channels is open). **USDC in open channels** and the **Open channels** row sum
deposit minus used over every channel that is not closed and whose deposit is
not pending (`openChannelsAtomic` in `channel-rows.ts`). To that they add the
channels the network shows for the wallet and this profile's journal does not
name, each at its deposit minus what its seller already settled (`elsewhere` in
the list, `walletChannelsAtomic`;
[ADR 0092](adr/0092-wallet-channels-from-the-network.md)). Main reads the wallet
balance and every channel of the wallet, those of this profile included,
together from one network state (`buyerWalletChannels`), within five seconds,
and the journal after it. `channelsAsRead` then corrects the journal's rows with
that reading: a channel whose deposit is already back in the wallet stops
counting, and a landed opening or recharge counts the deposit the network shows,
also before the journal records it. The window counts the channels only while
the balance of that reading is the one it shows (`readBeside`); when they
differ, Total and the open channels read "Checking…", or keep the last matching
reading while it still explains the balance (`withLastRead`), and the window
asks for a newer balance, first at once and then less and less often. When that
read fails, the window keeps the last channels it read while the wallet balance
is the same; otherwise the card and the row read "Not available yet", and Chat's
Total and open channels "Unknown", and Chat lists again after ten seconds and
then waits longer after each failure, up to five minutes (`unreadPollMs`). More
than 99 unfinished channels of the wallet on the network also count as a failed
read. Listing the channels does not always read the network: main reuses its
last reading (`walletScans` in `channels/scans.ts`) for up to one minute, or for
a whole opening, while the shown balance and the journal's confirmed deposits
stay the same. A question sent from Chat holds the readings back
(`question-phase.ts`, set by the run queue): from the start of its check before
sending until its first text, main answers with the last reading and the last
SOL balance, or with no reading when the journal changed. Once the answer
arrives, each changed balance is read once, a reading that failed or came late
is repeated, and one more reading follows when the question ends. A question
sent with an API key does not hold them back, because the journal cannot tell
one that is running from one in doubt; the limits above still apply to it. Every
opening, recharge and return that the journal names after the last reading moves
money between the wallet and a channel without changing the total, so
`channelsSince` looks for the moves that explain the balance shown and counts
with them: moving the only deposit to another seller keeps Total, and the bar
stops saying "opening", without a new reading. When no set of moves explains it,
both amounts read "Checking…" until the first text, and the first list after
that text reads the network. A reading that failed or does not match the balance
is repeated after 10, 20 and 40 seconds and then less often, up to every five
minutes, and so is a list that `channelsSince` worked out (`inferred`), because
money from outside with the same amount as a pending move looks like that move.
While a question runs, such a list is asked again only after a reading that
failed. Listing it again (`reused`) is not one more failure, and **Refresh**
reads again at once unless a reading is running. The Channels tab lists only the
pool. A deposit that is still pending is never added to that sum; it is named
apart as money that is opening (`openingChannelsAtomic`), and the card's figure
reads "1.50 opening" when every live channel is still opening. A released
opening leaves the list. **Available USDC** is the wallet balance as the status
bar shows it, without subtracting that sum: a channel deposit has already left
the wallet. Every screen shows the newest balance read for the same wallet and
network, whichever screen read it (`createSharedBalance` in
`buyer-funding-reads.ts`); a failed read stays with the screen that made it. The
status bar reads it again when a request sent from the app ends, and Overview
when a deposit enters, opens in or leaves a channel. Until the first list
arrives both read "Checking channels…"; if the list call fails before any list
has arrived, they read "Not available yet". An empty wallet reads "No USDC in
your wallet". **Spent USDC** adds the API keys' spending to what the chat paid
(`chatSpentAtomic` in `spent-detail.ts`): the spending of the active chat budget
or, without one, every answer paid from this wallet and network since the window
opened, also after the buyer restarts with a new policy. While charges of
earlier answers are being confirmed, **Spent USDC** shows what is known and,
below it, the sum of their maximums ("Up to 0.00001 more being confirmed";
`spentFigure`), counting only this wallet, network and, with an active chat
budget, its session. **Spent USDC** shows no figure while the chat budget or a
key reservation is under review ("Can't be shown while a payment is being
checked") or when the spending cannot be read ("Spending could not be read");
`spentDetail` in `spent-detail.ts` picks the text. In other cases, such as
before the first read, the figure is missing without a reason.

The window also reads the balance by itself, so a top-up shows without
**Refresh** (`watchBalance` in `balance-watch.ts`, started once by
`useBalanceWatch` in `desktop-app.tsx`; the times are `BALANCE_WATCH` in
`ui/constants.ts`). It reads when you return to the window, every five seconds
while **Add funds** is open and every five minutes otherwise. After ten minutes
with **Add funds** open and no change in the balance, it reads every five
minutes too. A read never starts while the previous one of the watch is running,
returning again within five seconds waits for the rest of them, and a failed
read leaves the figures as they are. In a hidden or minimized window the balance
and the channel list are not read in the background: the watch and the list
polls of Chat and Billing stop, and the retries after a failure and the reads
after a question, a channel change or a wallet change wait until the window is
visible (`whenVisible`). An action you started, such as sending a question or
closing a channel, still finishes its own checks, and a recovery in progress
keeps being checked. Each balance read is four RPC calls, two of which count
against the daily budget of the [RPC proxy](rpc-proxy.md#bindings-and-secrets):
24 per hour with the window visible. The window also looks at the channels of
the local journal every five seconds, without any RPC call (`watchJournal` in
`journal-watch.ts`, `CHANNEL_SCAN.JOURNAL`), because an API key or Auto can open
a channel that no screen asked for. When a channel or its deposit changed, Chat
lists the channels and the balance is read once; between sending a question and
its first text only the list runs, with the last reading. Listing the channels,
which Chat does after each new reading and Billing every ten seconds, reads the
SOL balance with two calls and, when the last reading no longer serves, the
wallet's channels with three more, one of them `getProgramAccounts`, to the
configured RPC, outside the proxy, which refuses that search.

**The Chat composer bar** shows **Total USDC**, **Available USDC** and **USDC in
open channels** from one calculation with Billing: `composerFigures` in
`composer-funding.ts` takes the wallet balance from the funding observation and
the open-channel sum from `useOpenChannels`, which reads `desktop:channels-list`
and is read again when a request starts or ends and when the wallet balance
changes. Total is Available plus the open channels. While a deposit is opening,
the wallet balance may still include it. One store for the whole window
(`opening-money.ts`) decides whether it does, so Chat, Billing, the status bar
and the wallet show the same amount. It is fed by every channel list and every
balance reading, keeps each explanation of how the balance moved (a deposit
left, a refund arrived), and takes the deposit out of the shown balance when all
of them agree. Total then stays the same during the whole opening, also when the
deposit moves from one seller to another, and a deposit that fails is available
again. When they do not agree, because the app started during the opening or
other money moved, the amounts read "Checking balance…" and "Checking…" until a
new reading or list settles them. The app lists the channels and, when a change
is not read yet, the balance every ten seconds for that. After five minutes
without an answer (`openingChecks`) the balance reads "last checked" and Total
"Unknown". A reading older than one minute, counted from its start, is taken
again before it is used for an opening. A first list that fails or takes more
than three seconds does not hide the balance; the app keeps listing, and reads
the balance again once a list arrives. A balance cannot tell the deposit from
another movement of exactly the same amount. These amounts are only shown: what
decides a payment, **Send** and the notices that ask for funds keep the wallet
balance as read. A seller can close an idle channel by itself, and its refund
can reach the wallet before the app lists the channel as closed. Total does not
count it twice, because the reading that brings the new balance also shows that
the channel no longer holds the deposit; until that reading, Total reads
"Checking…". A top-up of exactly what a channel would return is told apart the
same way: the reading shows the channel still holding its deposit, and Total
counts both at once. When a deposit enters, opens in or leaves a channel, and
when the first list names a live channel, Total waits for a balance read that
started after the change (`moneyAgreement`), unless the list already comes with
the balance shown, so a new deposit is never counted twice. A read that overlaps
an older one counts as old, because the main process may answer both with the
older result. If the new read fails, the balance is marked "last checked" and
the read is tried again at the pace below. Spending from an open channel moves
no wallet money, so it needs no new balance read. While a channel is opening,
the bar lists the channels again every ten seconds. When the buyer accepts to
prepare the channel of a seller you picked, the bar lists them at once and then
every five seconds for one minute, so the deposit shows before you ask anything.
When the picked seller cannot be checked, the bar reads the wallet balance alone
and shows it; the seller stays unchecked, so the question is still held back.
When a wallet balance read fails, `composerFigures` keeps the last verified
balance from the observation, marked "last checked", and Total reads "Unknown",
because that amount plus a deposit made since it would count the deposit twice.
`balanceRetryDelay` in `status-balance.ts` retries the read in the background
after 5 seconds, 15 seconds, one minute and then every two minutes until the
balance is known, also when no answer came at all, without clearing the figures
shown (`BALANCE_RETRY` in `ui/constants.ts`). The main process asks the running
buyer for the balance (`GET /v1/gyblos/balance`), so a signed-in mainnet buyer
reads it through the [RPC proxy](rpc-proxy.md#buyer-routing); it reads the
configured RPC itself only when the buyer does not answer. When the buyer starts
paying from another wallet, for example after a restore, or stops while it
switches, the main process tells the window (`desktop:x402-payer`), which reads
the status and the balance again; reading the status also starts a stopped
buyer. An unknown figure with no earlier amount reads "Unknown", never 0. If the
chat has a spending limit, no error is shown, and the bar is not showing "Review
payment", the bar shows the percent of it that is spent, and "Free models only"
at a zero limit. "Review payment" appears, with or without a limit, when an
unfinished payment stops every new question, or when the active chat budget was
set before the buyer last restarted. A question in doubt stops only its own
seller and does not show it. The percent counts the most each question in doubt
can cost. With no spending limit the bar shows no percent item. A pick the pool
refuses opens one notice, and the pool's reason decides which one. **Channel
spending limit reached** (`ChannelLimitNotice.tsx`) opens only when the continue
limit you set does not cover the new deposit. It shows the limit, **Deposits in
channels** (the [committed amount](payment-sessions.md#multiple-sellers) of each
open channel plus that of a retired channel that the pool still counts; the
bar's **USDC in open channels** subtracts what the channels have spent), what is
free under the limit and the minimum limit for one more channel. **Raise limit**
runs `configure-when-exhausted` with the continue limit only after the user
clicks it, checks that the saved value is the one requested, and then continues
to the seller. **A channel is still opening** opens when the pool refuses the
pick because a request is still funding, confirming or uncertain and a pool
channel is opening. **An earlier request is not finished** opens for the same
refusal when no channel is opening. **This seller can't open a new channel yet**
opens when this seller's last channel is not finished or its history is full;
choose another seller. When the pool is over its limit and this seller has no
channel in the pool, the limit notice opens first; after you raise the limit,
this notice opens only if this seller's saved history still refuses a new
channel. A refusal with no known reason opens **A new channel can't open yet**.
None of these mentions a limit unless the continue limit notice opens, so with
no limit set the app never says **Channel spending limit reached**. **Review
channels** opens **Billing → Channels** from each notice; **Check again** only
reads the channel list and funding observation and never retries a deposit,
clears a journal or releases a pool entry.

## Run locally

### Prerequisites

- Node 24.22.1 or later and the pnpm version pinned in `package.json`.
- A frozen install: `pnpm install --frozen-lockfile`.

Start the app:

```sh
pnpm desktop:start
```

This builds the app and opens it with fresh temporary Chromium session data. The
renderer stays isolated and has no network access. The host also starts a
resident utility process with the loopback-only Iroh binder and
`@gyblos/node/lifecycle`. It uses an ephemeral identity, no relays or discovery,
and no operational configuration or wallet; the sidebar's system status reads
its fixed, sanitized states.

Real inference needs the local buyer ([Chat with x402](#chat-with-x402)).

## Chat with x402

Chat pays through a local x402 buyer.

### The local buyer

The app starts its own buyer when it launches. On first start it creates a
dedicated buyer home in the app's profile directory with the shared buyer
initializer (`@gyblos/node/buyer-init`) and a buyer role for the selected
network. A new profile opens on mainnet (buyer home in `<profile>/mainnet`); a
profile with an existing devnet buyer and no saved network stays on devnet, and
an unreadable network file falls back to devnet. A new configuration uses free
models only. The buyer runs the same buyer package the CLI runs, from its own
utility process (`apps/buyer/src/desktop-worker.ts`, staged as
`buyer-service.cjs`); the renderer never imports another app.

Each Solana network has its own buyer home. Devnet keeps the profile directory
itself; mainnet uses its `mainnet` subfolder, with a mainnet USDC buyer role,
the mainnet discovery index and its own chat budget, channel journals and API
keys. Conversations are shared. The selected network is saved in the profile as
`desktop-network-v1.json`; without it the app follows the first-start rules
above. Changing it is refused while the buyer is busy: a buyer request, an API
key request, a settings change or a channel withdraw. Otherwise the app stops
the idle buyer, saves the choice and restarts to verify the selected network's
session before opening services.

The app can withdraw one reusable channel of the current network by itself
(`window.desktopRecovery`). A channel is listed when it is still open, has
unspent deposit and its seller is missing from the network's verified catalog in
two complete reads at least 25 seconds apart. That is longer than the index
keeps a page cached plus the time a seller waits to publish again, so one
renewal does not hide a seller from both. A read that failed or came back
incomplete does not count, and nothing is listed until the app has both reads,
about 45 seconds after it opens. While Billing or the recovery window is open
the list is checked again every 15 seconds, so a seller that comes back is taken
off it. Starting a withdraw needs the paying wallet the connected buyer is bound
to, and its key must be available; otherwise nothing stops. The app stops the
idle buyer, runs one withdraw step for that channel only in a separate utility
process that receives the paying key over its private port, then starts the
buyer again. The first step requests closure; once the channel's grace period
has passed the app runs the second step, which seals the channel and returns the
unspent deposit. A started withdraw stays listed, waiting and then done. It is
saved in the network's buyer home as `desktop-recovery-v1.json` before each
step, so it resumes after a restart while its channel is still in the buyer's
pool; finished withdraws of channels that left the pool are pruned from that
file. A busy buyer or an unavailable paying key retries a started withdraw after
30 seconds; on the first step they, like a refusal, leave nothing saved, so the
channel is listed as gone again. A step that throws retries after 30 seconds,
doubling up to 30 minutes, while the row stays waiting. A later step that is
refused, and any step that returns no result, an unreadable result or a failed
withdraw, is not retried on its own, and a restart does not resume it; only
Start runs it again, and the row shows when it can be started. Each remaining
transaction is estimated at 5000 lamports, shown next to the paying wallet's SOL
balance. Recovery applies the same checks as `pnpm buyer:withdraw:paid`, records
failures as content-free local diagnostics, and leaves every other channel
untouched. A channel generation retired after its seller settled early is not
listed; its deposit returns through the seller's close.

The managed buyer listens on loopback port `4033`, so its Base URL stays the
same across restarts, and its operator token stays in the host. If the port is
taken, startup fails instead of choosing another port. Free the port and use
**Retry local buyer** under **Billing → Limits → Manage chat budget**.

If the app has no connected buyer policy, **Billing → Limits → Manage chat
budget** offers **Connect a running buyer**. Enter the separately configured
buyer's **Local buyer URL** and **Private buyer connection key**. Only literal
`127.0.0.1` HTTP endpoints are accepted. Stop any other buyer that uses the same
home first. The button is not available while the app already has a buyer
policy; it does not switch an active managed buyer.

Relays: the Gyblos relays need no token. Set `GYBLOS_RELAY_TOKEN` in the app's
launch environment only for an owned relay that requires one. `GYBLOS_RELAYS`,
`GYBLOS_BUYER_RELAY_ONLY`, `GYBLOS_IROH_BIND` and `GYBLOS_IROH_EXTERNAL_ADDR`
from that environment are passed to the managed buyer.

### Pay for answers

1. Choose a paid offer in **Models**. The app sends without a seller
   confirmation, with the saved channel deposit and duration and the maximum per
   response (1 USDC when none is saved, or the channel deposit when that is
   smaller). The listed rates apply to that seller even above your price limits;
   the maximum per response still applies. If the seller raises its rates above
   the listed price, the request is refused before anything is sent
   (`PAYMENT_SESSION_PRICE_CHANGED`), and Chat offers **Review sellers**; the
   model list then shows the new rates. A lower rate is paid at that lower rate.
   If both rates drop to zero, the answer is free and nothing is charged. You
   can set an optional total Chat budget in **Billing → Limits → Manage chat
   budget**.
2. Write in **Chat**. Each message runs a real buyer execution. Each request
   reserves the configured maximum before it is sent, so the remaining budget
   must cover that maximum.
3. Channel approvals accumulate for batch settlement. A zero-price offer never
   creates a transaction.
4. Finish the session to close this desktop's permission. Confirmed payment
   references stay in **Billing → History**.

Stopping a paid question that still waits behind another request (for example an
agent's) restores its draft unless you have typed a newer one. Desktop asks the
managed buyer to cancel it through the owner-only
`POST /v1/gyblos/cancel-queued` route, matched by the `gyblos-queue-id` header.
The buyer answers `204` only when it can prove that the question never left:
while its request is still arriving, while it waits for an execution slot or for
a seller that refused the connection, or while its channel opens. Once the
question was written to a seller, even one that declined it, the buyer refuses
and Desktop keeps the existing payment review. There is one exception: while the
buyer pauses before it asks a seller again after an engine failure
([ADR 0074](adr/0074-ask-again-when-the-sellers-provider-fails.md)), it has the
proof that nothing was charged. It then answers `202` and ends the question with
that proof, and Desktop waits up to 5 seconds for it. After a `204` Desktop
releases the reservation, even if the original response is lost. A Stop that
arrives before Desktop hands the question to the buyer also ends it as not sent.
Once an answer has started streaming, Stop aborts it immediately.

When the hint says **Enter to send**, Enter takes the question at once. If the
chosen seller's channel is still being checked, or another request of the app is
running, the question waits in the chat as **Waiting for response** and leaves
by itself, once, when that ends; Stop ends it as not sent. A channel check that
cannot be read is tried again four times (`SEND_CHECK` in
`apps/desktop/src/ui/constants.ts`), and then the question ends as not sent with
its reason.

While a question waits for a seller that said it is busy, the chat shows "The
seller is busy with other requests." in place of **Waiting for response**, for
free, paid and credit questions. The buyer process tells the app over its own
message channel (`buyer-seller-wait`), matched by the queue id. It goes back to
**Waiting for response** when the seller takes the question, and a refused
connection never shows it.

A legacy buyer profile without channel settings first accepts the spending
maximum, then verifies the channel before the seller can be confirmed.

In **Billing → Channels**, **Check status** on an **Opening** row runs the same
bounded pool check as the chat budget when available. The app reads the list
again and matches both seller and channel before reporting an open channel or a
returned amount. If the channel is still opening, check again later.

In **Models**, select a paid offer and choose **Check payment channel** to see
its verified status, remaining escrow and wallet balance. **Check status**
checks that seller through the [buyer reconciliation job](channel-reconcile.md)
and refreshes the observation. **Check channel status** in the chat budget
requests a bounded pool check. Both can record a verified return without opening
a channel, sending a question or starting a withdrawal. A budget check reads the
pool again under the original deadline and leaves unsigned bills and uncertain
requests blocked for their own seller. If another pass is running, try again
after it finishes. When an API key reservation needs review, **Check status**
first checks for finalized evidence and reconciles the reservation when
possible. **Refresh wallet** only updates the observation. The app checks an API
key reservation in doubt by itself, and the keys stay usable with other sellers
meanwhile. **Review payments** in **API keys** and **Connect agents** appears
only when the key ledger itself cannot be used; it runs the same check first and
opens **Billing** if the review remains. Before sending to a pinned paid seller,
Chat checks the channel again and keeps the draft if spending is blocked. When a
paid seller is picked and the wallet is short of 0.01 USDC, the app adds what
the buyer could recover from idle channels with other sellers (`idleAtomic`,
from `switchingCredit`), under the buyer's own rules: only with **Continue with
the same seller** and automatic opening on, never a channel with an answer in
progress, a payment in doubt or a past expiry, and only when the wallet plus
those refunds reach 0.01 USDC within the continue limit. Picking the seller
closes nothing, and the channel is not opened ahead: the buyer closes those
channels and opens the new one when the question is sent. Paid Auto shows no
such amount: when the question is sent, the buyer first uses an open channel
that can answer it, and closes idle ones only when none can. A known short
wallet does not block the send: when idle channels cannot free enough balance
either, the buyer refuses it with `INSUFFICIENT_WALLET_BALANCE` before anything
is signed, and the failed turn shows the balance and the network with **Copy
wallet address**, **Refresh balance** and, once the balance can open a channel
(at least 0.01 USDC, or the deposit), **Send again** for the kept draft. A draft
that needs a new channel the balance cannot fund is refused before anything is
sent. A locked wallet offers **Unlock wallet** and never asks for the backup.
Choosing paid Auto with a short wallet also stays in Chat. If the wallet
observation fails, the last verified balance and its time appear when available.

**Settings → Payment channels** holds the **Open payment channels
automatically** switch and the **Deposit per channel** field (0.01 to 1 USDC,
disabled while the switch is off). A change waits for an idle managed buyer,
then the buyer utility process writes `[channels] automatic` and `deposit_usdc`
in `config.toml` and the buyer restarts with a new policy. A deposit above the
continue limit, below the maximum per response or below the deposit of a channel
still open is refused; the open-channel refusal comes from the buyer utility
process with its own exit code (`BUYER_SIDECAR_EXIT.OPEN_CHANNEL_DEPOSIT`) so
Settings shows that reason, and a channel journal that cannot be read also
refuses the change. The local buyer policy reports `automaticChannels: false`
only when opening is off. With it off, the app has no confirmation step yet, so
a paid request needing a channel stops until the switch is turned back on. A
renewal that doesn't fit the continue limit, or a seller switch from an open
channel, still blocks before sending, because the buyer refuses those with a
channel limit rather than a wallet shortfall.

The same section holds **When a channel runs out**, one choice of **Continue
with the same seller** (default, with no **Continue limit**: your wallet balance
is the limit), **Ask me** or **Stop: only use my open channels** (needs an open
channel). The buyer utility process writes it with `set-when-exhausted` and the
app reads it back with `channel-settings` after each managed connect; **Billing
→ Limits** shows it read-only. Without a limit the **Continue limit** field is
empty and reads "No limit"; clearing a saved limit and leaving the field or
pressing Enter saves `NO_SPENDING_CAP_ATOMIC` through the same
`configure-when-exhausted` action. **Ask me** and **Stop** keep a saved limit in
the buyer config without applying it, and choosing **Continue** again selects
it. Below it, **Most channels open at once** (1 to 16, default 5) is written
with `set-max-channels` into `max_channels` and restarts the idle buyer the same
way. In Chat, an answer that continued on a new channel shows the deposit and
the seller label. A never-sent refusal follows the current choice: Stop offers
**Change setting**; Ask me offers **Open a channel**, whose dialog resends the
question with a one-time replacement confirmation for the seller of the stored
channel; the continue limit offers **Raise limit** or **Ask me**. Without a
continue limit the app never shows an amount for it, and a refusal with that
reason says that a new channel can't open yet and offers **Check channels**.
These turns have no response details.

The chat model button keeps the last price listed by the seller you picked, also
while its listing is refreshed or missing. If the seller raised the rate, the
request is refused before anything is sent.

The Chat model picker checks paid Auto listings against the saved input and
output rates and response maximum before using their reported switching credit.
While that check runs, the composer names its step and Enter sends nothing, so a
question never goes to the model chosen before. The buyer checks the signed
offer again at dispatch. If the overview is partial, the picker checks the exact
model across up to eight index pages within one request deadline. Results are
capped at 64 listings. If no visible listing qualifies and the result is still
partial, the draft stays available for a later check. When the funds stop Auto,
a window says why and keeps the current model (`autoPickNotice` in
`pick-notice.ts`): a channel could not be read, the channels hold less than
**Most per answer**, some sellers did not load, or nothing is left to pay with.
The last one appears only when the wallet plus what every open channel would
return is below 0.01 USDC. Each window appears only when its text is true; every
other refusal keeps its short notice.

The signed quote decides whether an answer is free or paid. Paid execution keeps
the buyer's devnet, model, reasoning, identity and journal checks. The buyer
recounts usage for the catalog's Qwen3 models, `qwen3.6-35b-a3b`,
`qwen4-35b-a3b` and `deepseek-v4.1-flash-1214` with their pinned tokenizers. For
other models, it refuses a declared input count above its byte-based bound. It
checks the declared input against the text that was sent, and the declared
output against the delivered text. An answer with a count above what that text
can hold is paid within the request's limits, and the buyer then prefers another
seller at the same reasoning level or a closer one. Three in 24 hours, without
counting a small excess in the input, stop that seller for paid requests for one
hour, and a refused input count does so at once
([ADR 0062](adr/0062-stop-an-overbilling-seller-for-an-hour.md)). Its free
offers stay available. Finishing does not submit a deferred aggregate payment or
prove a refund.

The title bar's **Payment network** switch, shown with Developer mode on or
while on Testnet, reads and changes the network through the
`window.desktopNetwork` bridge (`network-model.ts`), held by one
`DesktopNetworkProvider` store per renderer. After a successful switch the main
process reloads the window, because the window cancels navigation the renderer
starts; if that reload does not finish (`DESKTOP_NETWORK.RELOAD_MS`), the app
relaunches on the new network. A change still pending after
`NETWORK_SWITCH.TIMEOUT_MS` fails with "Could not switch network", the switch
works again and the renderer reads the current network back. Both networks are
always shown: neither is selected until the bridge answers, the switch is
disabled while a change is pending, and without the bridge both networks are
disabled with an "… is unavailable" title. Arrow keys move focus; Space or Enter
selects. Network labels (system status, the composer, the chat budget) come from
the selected network or the policy's network. **Add funds** takes its title and
copy from the host's funding observation, not from the switch. On Mainnet it
shows the balance against the mainnet channel maximum
(`MAINNET_PILOT_MAX_USDC_ATOMIC`) and no faucet. **Billing → Overview** lists
channels whose seller is gone under **Seller channels** from the
`window.desktopRecovery` bridge (`recovery-model.ts`). The renderer validates
every row, keeps **Recover** disabled until the wallet holds the SOL the
transactions need, refreshes when a recovery dialog opens, and polls while a
recovery waits or a row is short of SOL. When Start returns a row that did not
start, the dialog says "Recovery did not start. Try again in a moment."; errors
belong to their channel and clear when its dialog closes. A waiting row that
will not resume after a restart is a halted step: it reads **Recovery stopped**
and offers **Try again** once its `readyAt` has passed. The main process owns
signing, fees and the withdraw itself.

The paying account is the protected wallet the local buyer is bound to, normally
the active one; see [Paying wallet](#paying-wallet). Only the known devnet and
mainnet USDC mints are labelled USDC; other assets show atomic units.

### Safety rules

- Metadata and the Chat route require bearer authentication, reject any
  `Origin`, and bind each request to the buyer's policy identifier. A restarted
  or reconfigured buyer cannot run under an old approval.
- The host saves a private Chat permission and reservation before each send. A
  question whose charge is unknown blocks only its own seller, including after a
  restart. The most it can cost stays committed against the chat budget, and the
  app checks it in the background until its charge is proven. A budget record
  that cannot be read, or an unfinished question of an old version without a
  payment reference, still blocks every new message. Only buyer proof that a
  request was never sent releases its reservation.
- There is no automatic prompt retry, and the app never removes or retries a
  financial journal entry. Resolve uncertain payments with the buyer
  [recovery](recovery.md) commands. Commands that sign, such as
  `pnpm buyer:withdraw:paid`, read the buyer key file, which a desktop home does
  not keep.
- The budget covers desktop Chat only, not other clients or agents that use the
  same buyer or wallet.
- Receipts are recorded only after the buyer's chain verification. Their
  abbreviated signatures open the Solana explorer on the receipt's network
  through a main-frame host action; the renderer cannot supply an explorer URL.

## Local history

Conversations and drafts are saved privately in the persistent desktop profile,
with model and payment labels and opaque x402 session links. Failed turns can
record a fixed reason such as an unresolved API key reservation or a seller
refusal. The archive omits remote error text. Credentials and signed payment
payloads are excluded. Storage is local, not synchronized, and conversation
content is not encrypted.

- Restoring history never resumes inference, acknowledges a response or
  authorizes spending. An incomplete response reopens as interrupted. The turn
  shows its recovery action. A verified pre-dispatch refusal records that the
  turn incurred no charge. Each never-sent refusal shows its own reason and next
  step; a code the desktop does not list shows the static reference
  `BUYER_NOT_SENT_UNMAPPED`, never the remote text. When an earlier key
  reservation caused the refusal, the turn retains its spending review action.
  Editing a declined question preserves an existing draft in its conversation. A
  budget status check does not itself establish a charge for the specific turn;
  the review of a stopped paid answer below does. Check status on a key review
  reads whether the authenticated key ledger currently allows requests. A key
  review refusal asks clients to stop automatic retries. Each client controls
  its retry behavior. Before streaming starts, a review refusal returns HTTP 503
  for Chat Completions and Anthropic Messages or HTTP 400 for Responses, with
  `x-should-retry: false` in each case. A stream that has already started keeps
  HTTP 200 and signals the failure in its final event. For interrupted paid
  responses it can reconcile local spending records against verified payment
  evidence. When the original session is unavailable, review the payment history
  in Billing → History.
- A paid turn whose money is in doubt shows one notice that says what is known
  (`moneyTurn` in `money-turn.ts`, texts in `money-copy.ts`). An unconfirmed
  channel (`PAYMENT_SESSION_STATUS_UNKNOWN`) and a payment that could not be
  prepared (`PAYMENT_SESSION_UNAVAILABLE`) say the attempt was not sent or
  charged and that the deposit may already be in a channel. An interrupted turn
  with no text says the charge is not known yet, or shows the amount once its
  charge is recorded. A question sent only on the welcome credit
  (`CHAT_FAILURE.WELCOME_CREDIT`) says that nothing was charged to the wallet.
  Refusals the app makes itself carry their reason (`PaidSellerLimitError`): the
  model has to be chosen again or can't be used, an earlier payment is still
  being checked, paid models are off, or the local buyer could not prepare the
  question. **Check channels** opens **Billing → Channels** and sends nothing. A
  turn that kept partial text shows **Check status** and **Review in Billing**
  instead, or **Edit question** once its charge is recorded.
- A stopped paid answer is under review until its charge is known. When the
  buyer approved a charge and the seller accepted it, the buyer's own channel
  record holds that amount, so the review records it as spent without reading
  the chain and without waiting for the channel to close
  (`acceptedRequestCharge` in `batch-request-review.ts`). The record is the same
  channel approval a finished answer gets: it is the most the seller can settle
  for that question. The amount can include a last part of the answer that never
  arrived (see Block checkpoints in [payment sessions](payment-sessions.md)).
  The chat saves the amount with the turn (`recordCharge` in `chat-state.ts`),
  so a turn with partial text stops saying that its charge is unknown, and the
  response and conversation details show the amount. **Spend** in conversation
  details adds only the payments recorded on the selected network. Without that
  acceptance, the review still waits for the channel's settlement.
- When the review proves that a question cost nothing, no payment is recorded,
  so the payment history does not change. The spending record keeps the
  question's id instead (`uncharged` in `x402-uncharged.ts`), the chat saves a
  cost of 0 with the turn, and the turn says that no charge was made.
- A question the app itself stops before sending, or that the buyer proves it
  never sent, is never shown as an unknown charge, also while another payment is
  under review.
- The buyer does not tell the app three cases apart yet. A question repeated
  after an interrupted paid answer arrives as an unconfirmed channel. A seller
  model that fails before charging arrives as an interrupted turn. A seller the
  buyer stopped using arrives as a payment that could not be prepared.
- A verified channel refusal links to Billing for channel status or to Models
  for changed seller terms or a replacement.
- Earlier desktop versions may decline to load archives containing newer turn
  metadata. An unreadable archive disables saving and preserves the original
  file. Reopen it with the newer desktop version to recover the conversations.
- A readable archive with an unsupported payment method is cleaned on load:
  messages using that method are filtered out and the sanitized archive replaces
  the file.
- x402 history holds verified references and amounts, or an explicit free result
  with no hash. Uncertain values never appear as confirmed spending or available
  balance.
- Local dates are when this device observed a record, not the chain's block
  time.

Chat automatically lists signed network offers and refreshes them while the app
is open. Each paid listing identifies its seller and shows input and output
prices in the selected network's USDC per million tokens. Choose a seller and
confirm the displayed channel terms. A question to a seller you chose does not
wait for the buyer's own list of models, and that list cannot refuse it. The
buyer verifies the seller and quote before sending the first paid message, and
it opens the seller's channel when you confirm the listing, if the wallet can
fund it. A listing that expires while the question waits for the buyer or for
the channel does not refuse it: the app reads the listing again, and the buyer
accepts a new quote only from the same seller, for the same model and at no more
than the price shown. A listing its seller no longer publishes, or a higher
price, requires a fresh selection. A seller missing from one refresh stays
usable until its signed listing expires, at most 90 seconds; after that the app
reads that model's listings again, at most once every five seconds for each
model. If a refresh shows it at another price, the old listing leaves the list;
the buyer never pays more than the price shown.

The menu keeps a listing for up to 70 seconds after the last read that had it,
so a seller that is renewing its listing does not disappear for a moment. A
listing kept this way is only shown: before anything is paid the app needs a
current signed listing from that seller. It leaves the menu at once when the
seller is listed at other terms, or when a new listing for the same model turns
a free one into a paid one. A search that finds nobody looks once more, one
second later, before it says so.

A zero maximum per response blocks paid chat. Raise `request.max_usdc` in the
buyer profile and restart the buyer. If you set a chat budget in Billing, its
remaining amount must cover that maximum. Choosing a seller does not change
either limit. A recorded answer approval counts toward the budget while
settlement is pending. The buyer supplies the deposit and duration shown in the
confirmation.

## Optional local chat timing

Set `GYBLOS_DESKTOP_ANALYTICS=1` in the environment of a new app process to
record aggregate chat outcomes and timings in `analytics/desktop.json` under the
app profile. The main process records accepted content deltas. The renderer does
not load the SDK. The
[local timing contract](gateway-analytics-plan.md#local-client-summaries) covers
the rolling window, metrics, failure handling and deletion. This option defaults
off and does not change receipt uploads.

## Network contact

The renderer has no network access. The host process makes these contacts:

| Destination                                                                              | When                                                                                                         | How to turn it off                                                     |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `api.github.com` latest release                                                          | At start and at most every 5 minutes, to show the update notice. It downloads nothing                        | `GYBLOS_UPDATE_CHECK=0`                                                |
| `github.com`, `objects.githubusercontent.com` and `release-assets.githubusercontent.com` | Only when you press **Update** on macOS: the release archive and its `.sha256`, and no other redirect target | `GYBLOS_UPDATE_CHECK=0`                                                |
| Discovery index (`/v1/models`, `/v1/sellers`)                                            | Model network checks and exact-ID lookups                                                                    |                                                                        |
| Gyblos relays and sellers                                                                | While the local buyer runs                                                                                   | Stop the buyer                                                         |
| Metrics collector                                                                        | Packaged app only: the managed buyer uploads receipts and telemetry observations, as a release CLI does      | `GYBLOS_OBSERVATIONS=off` stops observations; receipts have no opt-out |
| Solana devnet RPC                                                                        | On Testnet: the buyer's payment and identity checks                                                          |                                                                        |
| Solana mainnet RPC (`MAINNET_RPC_URL`)                                                   | On Mainnet: the buyer's payment and identity checks                                                          |                                                                        |
| Gyblos Explorer seller page (`explorer.gyblos.com/sellers/<node id>`)                    | Only when you open a seller from **Billing → Channels**                                                      |                                                                        |
| Gyblos Explorer address page (`explorer.gyblos.com/addresses/<wallet>`)                  | Only when you choose **See all channels in the Explorer**; the URL carries the wallet's public address       |                                                                        |
| Gyblos docs (`docs.gyblos.com`)                                                          | Only when you open a **Learn more** link                                                                     |                                                                        |
| GitHub issues (`github.com/Gyblos/gyblos-node/issues/new`)                               | Only when you choose **Report a bug on GitHub**; the URL carries the app version                             |                                                                        |
| Solana explorer (`explorer.solana.com`)                                                  | Only when you open a payment reference; Testnet links add `?cluster=devnet`                                  |                                                                        |

`GYBLOS_COLLECTOR_URL` from the launch environment overrides the collector
address. See [receipts](receipts.md) and [telemetry](telemetry.md) for what is
uploaded.

## Protected local wallet

The app creates its private data folder and starts the buyer without asking for
a folder and without touching protected custody. Until an unlock succeeds, the
wallet is **locked**: no address, backup-verification claim or balance is
exposed. Passive status, opening **Billing** and quitting with an unused wallet
never consult OS encryption.

**Starting the buyer.** When another process still holds the buyer home, for
example the buyer of an app that was just killed, or its lock cannot be taken,
the app waits for the refused buyer to leave and asks again after 1, 2, 4 and 8
seconds, unless spending needs review, a setting changes or the app is closing.
Any other refusal is shown at once, and a buyer that was ready and ended is
never started again by itself.

**Automatic unlock.** When a protected wallet already exists and this app has
finished its onboarding for it, the app unlocks it once at startup, without the
native explanation below, and the wallet view updates when that finishes. A
wallet with no onboarding marker stays locked at startup; unlock it from Billing
as before. A plaintext key file from an earlier version holds startup only while
it can be read. The OS may still prompt; on macOS, choosing **Always Allow** for
"Gyblos Safe Storage" stops later prompts. On macOS, any password goes only into
the system dialog, never a Gyblos form. Startup never creates a wallet, never
removes or replaces interrupted or empty custody, and reads nothing when no
wallet record exists, so the wallet stays locked. If the OS denies access or
secure storage is unavailable, the wallet stays locked, free chat keeps working,
the attempt is not repeated, and the manual unlock below still asks.

Creating a wallet and every explicit unlock need a user action:

1. In **Billing → Overview**, choose **Details** on the **USDC wallet** row,
   then **Set up or unlock wallet**. The row shows the paying wallet's balance.
2. A native explanation appears before any secure-storage availability check,
   encryption or decryption. **Continue** permits access; **Cancel** keeps free
   chat running with the wallet locked. The automatic startup unlock shows no
   explanation.
3. The OS may then prompt. On macOS, any "Gyblos Safe Storage" password goes
   only into the system dialog, never a Gyblos form. Linux may ask to unlock
   GNOME Keyring or KWallet.

Denied or unavailable access, at startup or in an explicit attempt, is not
retried until another explicit action. An explicit attempt asks for the
explanation first, even when it overlaps a denied startup unlock.

Approved access creates an Ed25519 wallet only when its dedicated directory is
absent or empty. Existing state is read without creating another identity; a
missing original inside a retained wallet library never generates a replacement.
The active address and backup-verification metadata are checked again on each
unlock in each new process, automatic or approved, and after each wallet
operation, never by background polling.

- The original wallet lives under
  `app.getPath('appData')/gyblos-wallet/wallet-v1`. Restored wallets get
  separate address-named stores in the wallet library, whose paths
  `@gyblos/config` owns. Only OS-encrypted private material is on disk.
- Chat and API keys receive only the public address and status. **Copy address**
  copies only the selected wallet's public address, through a narrow host
  action, with or without a verified backup.
- **Settings → Wallet → Show private key** exports the active wallet's 64-byte
  key pair as base58, the format Phantom and Solflare import. The renderer asks
  only after a 1.5 s hold (a keyboard hold asks on release, so a held key cannot
  answer the dialog). One no-argument host action answers only the current main
  frame of an unlocked wallet, then shows a native confirmation modal to that
  window on every request (**Show private key?**, the app's warning, **Show
  key** and **Cancel**, Cancel by default). Only **Show key** returns the key;
  Cancel or closing returns a cancelled result and the renderer shows nothing.
  The host rechecks the frame after the dialog and after the read and never logs
  or reports the key. The renderer keeps the key only while it is shown and
  drops it on **Hide** or close. **Copy** sends the shown key back to a second
  action-only host call, which writes it to the clipboard only if it equals the
  wallet's key, because the renderer has no clipboard permission. The same
  clearing path covers API key secrets. The host clears the clipboard 30 seconds
  later and, for a wallet key, when the reveal closes, only while it still holds
  the copied secret. Public address and URL copies are ordinary clipboard
  writes.
- The app queries the balance of the address the local buyer pays from, which is
  the active wallet once the buyer has been bound to it.

> **Warning:** **Add funds** shows the paying address when the active wallet is
> unlocked and is the address the local buyer pays from, even without a verified
> backup. Funds in a wallet without a verified backup are lost with the
> computer; the buyer's explicit skip is the only safeguard, and a reminder
> stays until a backup is verified.

### First-run wallet gate

Until the profile has an onboarding marker, the main window renders a
full-window wallet setup instead of the app
(`apps/desktop/src/ui/WalletOnboarding.tsx`, state in `onboarding-state.ts`). It
has two steps, **Set up wallet** (or **I have a recovery file**) and **Save
recovery file…**, shown as **Step 1 of 2** and **Step 2 of 2**. Saving writes
the recovery file and opens it again in the same host call, so there is no
second file picker or password. When the profile marker is missing, the host
checks for an existing wallet without decrypting it. **Unlock wallet** opens
existing storage only. If detection fails, **Try again** checks storage without
creating a wallet. **Restore from file…** asks for the file before its password.
The gate ends when:

- the saved recovery file is checked (marker `verified`);
- a restore adds and selects the restored wallet (marker `restored`); or
- the buyer confirms **Skip anyway** in the save step (marker `skipped`).

The ready screen shows the host-built label of the saved file and the wallet
address. **Learn more** in the footer opens the public first-open guide through
a host-owned action. Copy stays short: each step title has a **?** tooltip with
the details, such as the system keychain (macOS Keychain, GNOME Keyring or
KWallet) that encrypts the wallet key so Gyblos can pay without asking for a
password each time.

The marker is a non-secret file, `desktop-onboarding-v1.json`, in the persistent
desktop profile, read and written by the host. Renderer storage is not used: its
session directory is temporary and removed on quit. The marker holds no address,
key or password and only decides whether the gate shows, so a later launch never
needs device approval to open the app. Funding follows `fundingAllowed`, which
needs only an unlocked active wallet that the local buyer pays from. After a
skip, and whenever the unlocked active wallet has no checked recovery file,
**Billing** shows a reminder whose **Save recovery file** reopens the gate.
Funding, paid sellers, paid Auto and API keys are not locked. A reopened gate
offers **Back to Gyblos** instead of **Skip for now**. When the wallet later
reports a verified backup, the marker becomes `verified`. On first run, secure
storage that is unavailable or needs recovery keeps the gate open with **Try
again**.

Backup, verification and restore are described in
[Desktop wallet backup and restore](desktop-backup.md).

| Platform | Protection and limits                                                                                                                                                                          |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS    | Electron asynchronous `safeStorage` backed by Keychain. Continuity across distributed updates needs consistent code signing                                                                    |
| Linux    | Electron 45 synchronous `safeStorage`, restricted to the `gnome_libsecret` or KWallet backends. Missing, `basic_text` and unrecognized backends block creation; there is no plaintext fallback |

Linux uses the synchronous encryptor because it can identify the backend;
Electron 45 does not expose that for the asynchronous provider. Upgrading to
Electron 46, which removes the synchronous methods, requires migrating this
adapter. See
[Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage).

Durability:

- Existing, interrupted, corrupt or inaccessible wallet data is never silently
  replaced, and importing a backup does not repair it. It is kept for
  inspection.
- POSIX directories and files are owner-only and flushed.- Explicit unlocking is
  shared, and an orderly quit waits only for wallet work already started. After
  approval, or while the startup unlock waits on the OS, an unresponsive OS
  secret-store prompt can delay quitting; an unused wallet never does.
- Plaintext is briefly present in main-process memory, and JavaScript strings
  cannot be reliably zeroed. The active key pair stays in the buyer utility's
  memory until it exits. This is not a Secure Enclave wallet.

### Paying wallet

The key that pays sellers is the active protected wallet's key. There is one
key, one address and one backup.

- **Delivery.** After an unlock (automatic at startup or approved), a wallet
  selection or restore, and every managed buyer start, the host decrypts the
  active key and posts it as a 64-byte key pair over the buyer utility's private
  parent port (`BUYER_SIDECAR.PAYER`), but only when the buyer reports the
  active address as its payer. The key follows whichever comes last, the unlock
  or the buyer's connection, so a buyer that starts before the startup unlock
  still receives it. The buyer (`@gyblos/node/buyer-payer`) keeps it in memory
  after checking it against the `buyer` address in its `role.json`. Without it,
  every paid request stops before quote checks with `PAID_BUYER_PAYER_LOCKED`
  and is reported as never sent. A request that reaches the buyer in the gap
  before its key arrives takes the same path, so send it again. Free chat needs
  no key, and passive status never decrypts.
- **New buyer homes.** The buyer utility creates its role with
  `keylessBuyerRole`: the key file that role setup has just generated is deleted
  at once and never used for payment, so `role.json` names a placeholder address
  until the first binding.
- **Migration.** A home from an earlier version keeps a plaintext
  `buyer/buyer.json`. On approved unlock the host reads it with the role-key
  file checks and adds it to the wallet library as another wallet, creating a
  fresh `wallet-v1` first when none exists. The automatic startup unlock never
  moves it: while that file exists and can be read, the wallet stays locked at
  startup until an approved unlock moves it. A plaintext key never becomes the
  original wallet. When the buyer's `role.json` names that key, as it does in
  every home an earlier version created, the moved key becomes the active
  wallet, so the paying address and its funds do not change. The exception is an
  approved first restore into an empty wallet home. The restored wallet stays
  selected while the host protects the previous payer. The normal restrictions
  on rebinding still apply. The host deletes `buyer.json` only after the
  protected copy reads back with the same address and any required selection
  succeeds. A key file or `role.json` that cannot be read, a failed import, a
  failed selection or a failed deletion leaves the file in place and writes no
  diagnostic record. While the file remains readable, the wallet stays locked at
  startup, and each approved unlock of a locked wallet tries the move again. A
  key file that cannot be read does not hold startup: the wallet unlocks and the
  key is not moved. While the file exists, the buyer cannot be rebound to the
  active wallet, so paid requests from the address in `role.json` fail unless
  that address is the active wallet. Free chat keeps working. An address already
  in the library is not imported twice.
- **Binding.** The buyer pays from the address in its `role.json`. When that is
  not the active address, the host runs the buyer utility with
  `set-payer <address>` while the managed buyer is stopped, then restarts it.
  The host first requires an idle buyer, no API key request in progress and no
  active chat budget; if one is pending it tries again on the next buyer start,
  such as an app restart. A chat budget survives a restart, so it must be
  finished first. A ledger already rewritten to the new payer by an interrupted
  binding is accepted as moved. `set-payer` holds the buyer runtime lock and
  refuses while `buyer.json` exists, while the home has a single-channel record
  or a pool entry, or while its API key ledger has any spend or a pending
  reservation. Those records are bound to the payer that created them. An unused
  ledger is rewritten to the new payer together with `role.json`, and restored
  if `role.json` cannot be written. After a refusal the host tries again only on
  the next unlock, selection or restore. A buyer bound to an inactive wallet
  receives no new key, although a running buyer keeps the key it already holds
  until it restarts.
- **Funding.** **Add funds** (its address, **Copy address** and the Circle
  faucet) and **Copy paying wallet address** require a ready active wallet that
  is the paying address; the wallet's own **Copy address** requires a ready
  selected wallet. Neither requires a verified backup. The host checks this as
  well as the renderer. The wallet summary's `fundingEnabled` field stays
  `false`.
- **Interrupted setup.** Creation encrypts and verifies the key before it claims
  `wallet-v1`, and it discards that claim when publication fails before any
  record exists, so a refused OS prompt or a failed write reports
  **unavailable** and leaves nothing to recover. The discard rechecks that the
  path is still the directory the attempt created. A claim that holds a record
  or another file, no longer matches that directory, or cannot be removed
  reports recovery. Approved unlock also removes an empty `wallet-v1` directory
  left by an earlier version and runs setup again; the automatic startup unlock
  leaves that directory alone. A directory holding any file is never removed.
- **Folders.** Deleting `gyblos-desktop` removes conversations, buyer settings,
  API keys and payment records, including open channel state, but not the paying
  key. The next buyer home binds to the active wallet. Deleting `gyblos-wallet`
  removes every key; only a verified backup recovers it.
- **Limits.** Paying needs a supported secret store, so Linux without GNOME
  Keyring or KWallet cannot pay. An earlier app version cannot pay from a key
  this version moved.

### Wallet library

The Node-only `@gyblos/desktop/wallet-library` entry is composed by the host
session. It requires an existing protected wallet and never creates a
replacement for missing, partial or inaccessible custody.

- `summary()` returns only public addresses and statuses, always with
  `fundingEnabled: false`.
- `restore(bytes, password)` imports a backup into a separate address-named
  store and leaves the original and the active selection unchanged. Duplicates
  are refused.
- `select(address)` publishes an authenticated, OS-protected selection by atomic
  rename; that rename is the commit point.
- `verifyBackup(address, bytes, password)` reuses the identity-bound
  verification record. A completed `restore` writes the same record for the
  wallet it installed.
- `adopt(secret)` adds a raw key, the migrated buyer key, through the same
  protected publication as a restore, without changing the selection. An address
  already present is skipped.
- `payingKey(address)` returns the selected wallet's key pair for the buyer and
  refuses any other address.

A private directory lock serializes instances; a remaining lock reports busy and
is never stolen. Failed writes and incomplete destinations stay for inspection.
The first import stages the protected selection in a private sibling directory
and publishes both together by rename. If interrupted before publication, the
original wallet remains accessible and an incomplete staging directory may
remain. Missing or corrupt selection metadata, while the library directory
exists, fails closed instead of selecting another wallet. Deleting or rolling
back the whole library is not detected.

## Check and package

```sh
pnpm desktop:smoke
pnpm desktop:package
```

`desktop:smoke` runs the compatibility view in a hidden window. A utility
process loads the pinned Iroh binding and `@gyblos/node/lifecycle`, runs two
synthetic loopback echo cycles, closes both endpoints after each, and reports. A
pass has two cycles, two round trips and `closed: true`; any failure, including
a renderer that never calls the bridge, exits nonzero. The smoke has no relays,
discovery, engine, wallet, payment or remote access, and reads no node data.
Native failures are reported without raw SDK errors, identities or socket
addresses.

### Paid journey in the real app

```sh
pnpm desktop:journey
```

`desktop:journey` builds the app from the source and walks a buyer's paid
journey in it: sign in, create and fund a wallet, choose a paid model and ask at
once, ask again, change model and return, a seller that answers 400, a channel
opened without asking, an app that dies during an opening, a channel closed from
Billing, and the wallet restored from its file on a second computer. A second
case gives a wallet only one deposit and asks two sellers in turn: the first
channel closes on its own to pay for the second, and that money may count only
once. A third stops an answer halfway and asks the same seller again. A fourth
checks that the app never sends a draft or picks a paid offer by itself. Holding
Enter in quick actions must leave the draft untouched. The buyer then replaces
it with a new question and sends that once. The journey waits for the exact
balance and open channel amount with nothing still opening, then checks that the
same funds appear only once.

The other files walk one situation each, with a wallet that holds about one
deposit: three models in turn with Auto, and with sellers chosen by hand; two
Auto questions with one deposit; the same change of model while the RPC refuses
some reads, and while the first seller answers another buyer; a channel that the
network refunded while the app was closed; a second computer that opens a
channel beside the one of the first; a wallet under the smallest deposit, and a
seller that is gone; a free answer stopped halfway; an app killed during an
opening; and an API key that asks two models. CI runs them in the `lab` job, on
Linux under a virtual display with the Electron sandbox on, and a skipped
journey fails its shard. By hand, run one at a time.

To run only one case, name it:

```sh
GYBLOS_DESKTOP_JOURNEY=1 node --import tsx --test \
  --test-name-pattern="one deposit once" tests/lab/desktop-journey-deposit.test.ts
```

What a stopped answer costs is read from the seller's own record, not assumed.

Only the edges are synthetic: GitHub sign-in, the chain, the sellers and their
engine come from the CLI end-to-end tests, in a temporary home. The chain
confirms a transaction after 2 seconds and finalizes it 13 seconds later. The
app runs hidden and never takes the focus, reads no installed profile and
reaches no outside address.

After every step the run compares what the window says (balance, openings,
channels, charges, returned money and texts) with what the synthetic chain and
the sellers' own records hold. A figure has 25 seconds to catch up with the
chain; a stopped answer that does not know its charge is a difference after 10
seconds, money that could not be read after 5 seconds, and more money than
exists (by over 0.001 USDC) at once. The bar of Chat may show a gray place or
"Unknown" for 5 seconds in a row and 10 seconds in all per step: a right reading
takes under 4 seconds, and a figure that stays away during one wait for the
chain is gone for 15. A channel row may say "Opening", "Returning", "Ended …
ago" or "Check status" for 15 seconds after the chain ended: the app looks again
every 10 seconds, and a reading takes up to 5. Channel rows are compared by
model, amounts and state, not by seller or end time. Any difference fails the
run, even when the payment itself is right. Each question prints the time from
pressing Enter to the moment the seller's engine received it, and to its first
text on screen, and splits the first one into the chain's own waits and the
rest; the run reports these times and does not judge them. When a case ends it
prints its temporary directory. A run that passes removes it, unless
`GYBLOS_DESKTOP_JOURNEY_KEEP=1` is set; a run that fails keeps one numbered
screenshot per view and `report.json`, with each difference as `read` and
`expected`, the machine load at each step and every change of the money figures
beside what the chain held. Look at the screenshots too: the run compares money
and known texts, not layout. With a heavily loaded machine, repeat a timing
difference before treating it as a defect.

The run needs Electron's own download. If it is missing the run fails and names
the command: `node apps/desktop/node_modules/electron/install.js`.

`desktop:package` builds an unsigned app for one target under
`apps/desktop/dist/packages/`, and its release archives with `.sha256` files
under `apps/desktop/dist/release/`:

| Target         | Archive                           | Built on   |
| -------------- | --------------------------------- | ---------- |
| `darwin-arm64` | `.zip` and `.dmg` of `Gyblos.app` | macOS only |
| `linux-x64`    | `.tar.gz`, and `.deb` (dpkg-deb)  | any OS     |

Each archive is named with the version
(`gyblos-desktop-<version>-linux-x64.deb`) and copied under a version-less name
(`gyblos-desktop-linux-x64.deb`), each with its own `.sha256`. Both names hold
the same bytes; the app's update check reads the versioned names.

````sh
pnpm desktop:package                       # this machine's target```

- Packaging stages compiled assets and the target's pinned Iroh binding; it
  copies no repository or operational directories. To build for another OS, add
  that platform to pnpm `supportedArchitectures` so its binding installs.
- No macOS x64 Iroh binding exists, so there is no Intel Mac package.
- Packaging never signs. The macOS app is sealed ad hoc, so Gatekeeper offers to
  open an app from an unidentified developer instead of reporting it damaged.
- Signing is a separate step on the app already in `dist/packages/`. In
  `apps/desktop`, `node --import tsx scripts/sign.ts --target <target>` signs it
  in place, then
  `node --import tsx scripts/package.ts --target <target> --archive-only` writes
  the archives, version-less copies and `.sha256` files from the signed app
  without packaging again. Only `darwin-arm64` is signed.
- The `.dmg` holds `Gyblos.app` and an `Applications` shortcut, so a user drags
  the app there. A packaged copy launched from the image, an App Translocation
  path or another folder also offers to move itself to `/Applications`
  (`apps/desktop/src/install-location.ts`); the buyer docs describe that prompt.
  On macOS, `scripts/sign.ts` builds it at
  `dist/packages/Gyblos-darwin-arm64.dmg` after the app is notarized, signs it
  with the Developer ID, notarizes and staples it, and checks it with
  `codesign`, `spctl --type open` and `stapler`. `--archive-only` releases that
  signed image; without one it builds an unsigned image from the app, and a full
  package run removes any earlier signed image. The `.zip` stays because the
  in-app update downloads the versioned `.zip` on macOS.
- With `GYBLOS_MACOS_SIGN_IDENTITY` and the three `GYBLOS_MACOS_NOTARY_*`
  variables, `scripts/sign.ts` signs every binary in the app with that Developer
  ID through `@electron/osx-sign`, with the hardened runtime and
  `resources/entitlements.mac.plist` (only `com.apple.security.cs.allow-jit`,
  which V8 needs), notarizes it with `notarytool` and staples the ticket through
  `@electron/notarize`. It then checks the app with `codesign`, `spctl` and
  `stapler`.
- `scripts/sign.ts` fails without a platform's signing settings, and a partial
  configuration fails instead of producing an unsigned package.
- The dependency audit rejects `plist` before 5.0.1, and 5.0.1 itself leaves a
  denial of service in the binary parser that 5.1.2 fixes. The current packaging
  chain (`@electron/packager` 20.3.1, `@electron/osx-sign` 2.7.2 and
  `@electron/universal` 3.0.6) still asks for `plist` 3 and imports its old
  default-export shape. Gyblos overrides `plist@<5.2.2` to 5.2.2 and applies
  `patches/plist@5.2.2.patch`, which only restores a default-export object over
  the named parse and build exports. `plist` 5 itself differs from 3: `<data>`
  returns a `Uint8Array`, invalid base64 throws, null and undefined values are
  omitted, and binary and OpenStep text is detected. The packaging tools use none
  of these. Upstream status: Electron has open pull requests that update `plist`
  in `packager` and `universal` but keep the default imports; none is known for
  `osx-sign`. Remove the override and patch when the Electron packaging chain
  supports a fixed `plist` release natively.
- The `.deb` installs to `/opt/Gyblos` and makes `chrome-sandbox` setuid root,
  which Electron's sandbox needs where unprivileged user namespaces are
  restricted (Ubuntu 24.04).
- The packaged app is one ASAR archive; only the pinned Iroh native module
  (`**/node_modules/@number0/**/*.node`) is unpacked beside it, because a native
  module cannot be loaded from inside the archive. Its JavaScript loader and the
  renderer, preload and workers stay inside the archive, where the integrity
  fuse covers them.
- Packaging flips Electron's fuses on the packaged binary, so it cannot run as
  Node (`RunAsNode`, `EnableNodeOptionsEnvironmentVariable`,
  `EnableNodeCliInspectArguments` off), loads only `app.asar`
  (`OnlyLoadAppFromAsar`), validates that archive's embedded digest
  (`EnableEmbeddedAsarIntegrityValidation`), and grants no extra `file:`
  privileges to the renderer (`GrantFileProtocolExtraPrivileges` off). The
  digest is written by the packager on macOS; Electron does not
  enforce it on Linux.
- The packaged executable accepts `--smoke` and needs no installed Node or
  workspace links. In a packaged build any other switch, such as
  `--remote-debugging-port`, `--inspect` or `--no-sandbox`, is refused with a
  message naming it before a window opens. That includes Chromium's
  single-hyphen spellings; whitespace around
  an argument is trimmed the way Chromium trims it. The one exception is the
  macOS process serial (`-psn_0_12345`) Finder passes when it opens the app from
  the bundle; it is not a Chromium switch and refusing it would break that
  launch. Run from a checkout (`pnpm desktop:start`) the app still passes
  switches through for development. A local user who can start the binary with
  arguments is already the same user, so this is defence in depth, not a
  privilege boundary. A Linux launch that needs Electron's sandbox disabled
  should install the `.deb`, which makes `chrome-sandbox` setuid root, rather
  than pass `--no-sandbox`.

`.github/workflows/desktop-packages.yml` runs by hand and from
`release-seller-image.yml`, which passes the tag; it has no pull-request
trigger. Its jobs:

- `macos` and `linux` install dependencies and package their target. They have
  no environment and no secrets. `macos` builds `darwin-arm64` unsigned; its
  archive goes to the signing job as the `unsigned-darwin-arm64` artifact, kept
  for 30 days, the longest GitHub waits for an environment approval. `linux`
  builds `linux-x64`, installs the `.deb` with apt and starts it with `--smoke`;
  its Linux packages are final.
- `sign-macos` starts once both packaging jobs finish, so it waits for the
  `desktop-signing` approval. It unpacks the unsigned macOS archive, signs the
  app when signing is set up, and writes the final archive with
  `--archive-only`.
- `smoke-macos` unpacks the final archive on macOS, checks its signature when
  signing is on (`spctl`) and starts it with `--smoke`. It also mounts the `.dmg`,
  checks its `Applications` shortcut, verifies the image and its app with
  `codesign`, `spctl` and `stapler` when signing is on, and starts the app from
  the mounted image with `--smoke`. They have no secrets.
- For a release, `publish` downloads the `desktop-linux-x64` and
  `desktop-darwin-arm64` artifacts by name, the signed macOS one last, checks
  every `.sha256` and that each versioned archive has a byte-identical
  version-less copy, then attaches all of them to that GitHub release.

Every job that installs dependencies uses
`pnpm install --frozen-lockfile --ignore-scripts`, so no dependency lifecycle
script runs in this workflow. The signing jobs keep the code that runs near the
secrets small. They run in the protected `desktop-signing` environment and sign
when its secrets and variables exist; with no pull-request trigger, a fork
cannot run this workflow at all. They build nothing, and run only
`scripts/sign.ts` and `scripts/package.ts --archive-only`, which does not load
the Electron packager. Each secret reaches only the step that uses it: the macOS
certificate and API key reach the step that imports them into a temporary
keychain, and the signing settings reach the signing step. Nothing is written to
`$GITHUB_ENV`. The keychain and the notarization key are removed right after
signing, even when it fails, before the archives are written.
`tests/desktop-release-workflow.test.ts` fails if any job installs with
lifecycle scripts, or if a job that can reach the signing secrets runs any other
`pnpm`, `npm` or `node` command, uses another action, writes `$GITHUB_ENV` or
gives a secret to another step.

The package jobs still build the app from the locked dependencies, so a
dependency compromised at build time could change what the signing jobs sign.
Signing cannot detect that; it only keeps the signing identity itself away from
dependency code. [desktop-signing.md](desktop-signing.md) lists the accounts,
secrets and variables. A release has these files:

| Versioned                                   | Version-less                      |
| ------------------------------------------- | --------------------------------- |
| `gyblos-desktop-<version>-darwin-arm64.dmg` | `gyblos-desktop-darwin-arm64.dmg` |
| `gyblos-desktop-<version>-darwin-arm64.zip` | `gyblos-desktop-darwin-arm64.zip` |
| `gyblos-desktop-<version>-linux-x64.tar.gz` | `gyblos-desktop-linux-x64.tar.gz` |
| `gyblos-desktop-<version>-linux-x64.deb`    | `gyblos-desktop-linux-x64.deb`    |

Links of the form
`https://github.com/Gyblos/gyblos-node/releases/latest/download/<version-less name>`
reach the release marked latest. Only a version newer than the current latest
becomes latest, and beta versions are published as normal GitHub releases, not
as prereleases, which GitHub never marks latest. The website can therefore use
these links and need no change per release. The release becomes latest when
`publish` creates it, before the `desktop` job attaches these files. That job
packages first; its signing jobs then wait for any approval the
`desktop-signing` environment requires before they sign and notarize. Until it
finishes, or if it fails, those links fail and running apps show no update
notice, because the notice needs the latest release to carry the app's build.
Approve it promptly and re-run it if it fails. The app installs an update only
when the buyer presses Update, and until signing is set up macOS Gatekeeper
asks once before the first start.

## Limits

- Offline wallet tests use disposable keys and fake OS encryption. They do not
  prove native Keychain or Linux secret-store behavior, cross-platform
  recovery or signed-update continuity. The manual `desktop-platforms.yml`
  workflow covers the backup exchange between systems.
- Utility process start and stop have deadlines that request termination. A
  forced exit is never a clean stop, and there is no hard bound if the OS
  refuses to terminate a process.
- Process-crash recovery and power-loss recovery of the
  wallet library are not established.
````
