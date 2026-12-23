# Desktop web preview

Review the buyer screens in a browser before changing the desktop app. The build
uses the current desktop renderer and shared components, with synthetic host
adapters in place of Electron, wallets, providers and payment services.

```sh
pnpm install --frozen-lockfile
pnpm desktop:preview:build
python3 -m http.server 5196 --bind 127.0.0.1 --directory lab/tools/desktop-preview/dist
```

Open `http://127.0.0.1:5196/?screen=connections&connection-state=ready`. The
`screen` parameter accepts `chat`, `connections`, `models`, `applications`,
`activity`, `payments` and `settings`. Use `connection-state=unconfigured` for
an unconfigured example. Subsequent navigation uses the normal desktop controls.
The spending limit starts unset; use `limit=set` for a 1 USDC limit, or
`limit=0&keys=empty` for the free-models-only limit without earlier spending.
Use `funding=ready` for a settled 2 USDC balance, or `funding=checking` to
review the balance while its synthetic check is still in progress. On Mainnet,
`funding=under` (0.40 USDC) and `funding=cap` (1 USDC, the pilot maximum per
seller channel) show the amounts in Add funds; `review=funds` opens that dialog
on Billing. `recovery=gone`, `recovery=waiting`, `recovery=halted` (a step
failed and waits for Try again) or `recovery=done` adds a seller channel whose
seller is gone to the Billing overview; `review=recovery` opens its Recover
deposit dialog; add `sol=low` for a wallet without the SOL that recovery fees
need. `fullscreen=1` hides the macOS window controls, as in full screen.
Account-wide settings start off: use `fallback=on` for the free-model fallback
and `testnet=hidden` for the post-launch network menu without Testnet. Use
`promo=free` on the Settings screen for an active free promo code example, or
`promo=<code>` with any code. The Testnet switch stays in the URL across
reloads; other example changes last only until the page reloads. A copied API
key is deliberately invalid. Connection examples can be copied from the setup
guide on the API keys screen.

## Buyer account proposal

In Settings, use `?screen=settings&account=new` to review the first sign-in.
Choose **Sign in with GitHub**, then **Simulate approval** to see the profile
linking step. **Not now** leaves the profile unlinked. **Link this profile**
shows the example account. **Manage session** offers local sign-out and a
separate confirmation for sign-out everywhere.

Use `account=out` for a linked profile that needs to sign in again, or
`account=mismatch` to simulate a different GitHub account attempting to use that
profile. The default is signed in. All account changes are in memory. The device
code is a placeholder. Only **Copy** writes the example code to the clipboard.
The preview does not contact GitHub, read an account, control access to other
preview screens, manage real sessions or change any wallet or keys.

Run `node --import tsx --test lab/tools/desktop-preview/buyer-session.test.ts`
with `CHROME_BIN` set to the Chrome executable to exercise the proposal.

## Sign-in and wallet access proposal

Use `?access=github` to copy a demo device code. Add `&copy-failed=1` to
exercise manual copying. **Open GitHub** simulates approval locally and shows
`?access=unlock`. Add `&cancel=1` to simulate declining the system prompt. Use
`?access=unknown` for a failed local wallet check.

**Restore from file** shows the file picker action. Choosing the example file
shows a password field. Use a synthetic password only. These screens never open
a file or access GitHub, a wallet or the keychain.

## Wallet onboarding

The desktop app opens on the first-run wallet onboarding until the wallet backup
is verified or explicitly skipped. The preview skips it unless `onboarding` is
set: `onboarding=new` starts without a wallet, `existing` with a wallet that has
no checked recovery file, and `unavailable` without secure storage.
`verify=fail` makes the first save (its check) or check fail. Saving, checking
and restoring are synthetic: no file dialog opens, **Change…** switches between
two synthetic folders, and **Learn more** opens the docs in a new tab.

The onboarding is the shipped two-step gate: **Set up wallet**, then **Save
recovery file…**, which saves and checks the file in one host call. The ready
screen shows the host-built label of the saved file.

Open `?screen=models&channel=unknown` to review paid channel status. The fixture
also accepts `eligible` and `settled`; an expired channel no longer opens a
review dialog, it is listed under Billing -> Channels. **Check status** on the
unknown fixture reveals a synthetic final settlement. Add `wallet=unknown` or
`wallet=zero` to inspect wallet evidence independently. The
`reservation=pending` fixture shows the reserved amount, usage approval and
settlement separately.

The paid-seller channel limit notice opens on load with `review=channel-limit`.
It uses `continue=2.5` (a 2.50 USDC continue limit) over the two open channels
(2.00 USDC of deposits, one of them 0.40 USDC spent), so 0.50 USDC is free,
under the 1 USDC deposit; the notice shows **Deposits in channels** 2.00 USDC
while the composer shows In open channels 1.60 USDC. `funding=ready` gives the
wallet 2 USDC. **Raise limit** saves the limit and selects the seller; **Review
channels** opens Billing. `review=channel-opening` shows the still-opening state
instead, with its own short text. `review=channel-pending` (no limit needed)
shows **An earlier request is not finished**; `review=channel-seller` shows
**This seller can't open a new channel yet**; `review=channel-neutral` shows the
neutral **A new channel can't open yet** with no reason from the pool.

The composer bar above the message box is the shipped `ComposerFunding`: Total,
Available and In open channels in USDC, with the Billing labels. Available is
the wallet balance: an open channel's deposit has already left the wallet, so
nothing is subtracted, and Total is Available plus In open channels. The network
stays in the title bar only. `funding=unknown` (balance not observed) and
`channels=unknown` (channel holdings not observed) show Unknown in place of a
figure, never 0. `limit=set` shows the percentage of a cap; with no cap the
limit item is omitted. `limit=used` (2 USDC spent against a 1 USDC cap) shows
100% of limit, the percentage capped at 100. `review=failed-turn` (an unfinished
payment) shows Review payment.

Open `?screen=chat&answer=thinking-streaming` for a turn that is still in
progress: the thinking section counts seconds from 7, reveals its text over
about a minute, and stays live because the answer has not started.
`answer=thinking-done` shows the finished turn with **Thought for 12 s**
collapsed above the answer, and its Response details split the output tokens
into thinking and answer. `answer=thinking-long` shows a reasoning text that
scrolls inside its section. The three thinking examples run on `glm-5.3-flash`,
a paid declared offer, and the composer shows the level that request used (High)
in every thinking state. Response details show a settled cost, with the thinking
tokens billed as output. Thinking is off by default. The composer's Thinking
menu lists only the levels the selected model declares, and the note that
thinking costs more output tokens appears only where a level above Off exists. A
recounted offer such as `qwen3-0.6b` (free) cannot think: its menu lists Off
only, and the default chat keeps an answer with no thinking section. Reasoning
text, prices and costs are synthetic.

## Approved brand assets

The browser build applies the approved brand kit 3.0.0 terminal symbol and the
published website's palette with darker layered surfaces proposed in this
preview. `brand.json` records the source revision and token mapping;
[DESIGN.md](DESIGN.md) holds the mockup tokens and shared components. Instrument
Sans remains the interface face; technical values keep JetBrains Mono. There is
one blue, `#0a28f0`; reading text stays neutral. Semantic status colors and
third-party artwork retain their existing meaning.

The two terminal SVGs are supplied brand-kit artwork with unchanged geometry.
The color tool marks are third-party artwork used unchanged: `codex-color.svg`
is Lobe Icons `codex-color.svg` at commit `7d7d0379` (MIT), and
`opencode-color.svg` is the opencode.ai favicon geometry (OpenCode, MIT; see
`apps/desktop/public/assets/tools/opencode-LICENSE.txt`). Both builds use the
artwork under `apps/desktop/public/assets/tools/`. Typography licenses and
attribution already live in `apps/docs/public/brand/`. The brand source is
[web-gyblos](https://github.com/Gyblos/web-gyblos): `web/src/brand.css`,
`web/src/components/focus-landing.css` and the versioned
`web/public/brand-assets/` distribution. No private vault content is required to
build this preview.

`brand-build.ts` selects the browser-only implementations under `views/` and
adapts renderer modules while bundling. The shared card is
`views/StatCard.tsx.preview` and the Payments layout is
`views/Payments.tsx.preview`. Their styles are in `preview.css`. The unmodified
desktop renderer is also built as a comparison baseline.

Keep the Testnet / Mainnet selector in the title bar. Use “Wallet address” for
the public address and “View transaction in explorer” for transaction links.
Omit the fixed network from wallet facts and other screen labels, including
accessible names.

The free-network caption beside Send is omitted in this proposal. The model
name, Free badge and actionable authorization/generation status copy remain
visible.

Follow the root `AGENTS.md` and `apps/desktop/DESIGN.md`: show the mockup,
obtain explicit approval, then port the accepted visual proposal to the desktop
app. Publishing this preview or its PR is not desktop implementation approval.

Billing shows one account spending limit covering chat and every API key. API
keys shows the individual limit of each API key. Revoking a key preserves its
past spending in the account total.

Open `?screen=payments&review=wallet-backup&backup=needed` to inspect the
recovery warning, or use `backup=verified` to see the green check. Both use
synthetic wallet metadata.

The status bar at the bottom of the window shows the system status summary and
the app version. With `update=available`, it shows a synthetic newer version as
an "Update to" button; pressing it opens a small dialog and starts the download,
with no separate consent step. The dialog shows a progress bar while the
synthetic download runs (2.4 s, 0 to 100%); then the footer shows "Update ready"
and the dialog offers only "Restart app", which shows a toast and restarts
nothing. A failed download shows "Update failed" and a dialog with "Try again".
The mockup downloads nothing, and no browser or release page is opened. Without
a newer version the footer shows no update control: there is no idle check icon
(option c of the footer decision). `footer=available|downloading|ready|failed`
pins one footer state for review: the Update button, the progress (frozen at
42%), ready and failure states. Open `review=system-status` to start with the
checklist open, combined with `node-state=error` or `backup=needed`.

Add `prompt=applications` to show the Applications prompt. `source` says where
macOS launched the copy: `disk-image` (`/Volumes/...`), `translocated` (App
Translocation), `other` (the default, any location outside Applications) or
`applications` (no prompt). `installed` says what is already in /Applications:
`none` (default), `older` (the move replaces it, and if the move works it goes
to the Trash), `current` (same or newer: the prompt opens that copy and closes
this one), `running` (same or newer and open: the prompt switches to it) or
`running-older` (an older copy is open: the prompt asks the user to quit it
first, then open this copy again; nothing is moved or quit automatically). For
example, `?prompt=applications&source=disk-image&installed=current`. Every
variant says that a Dock pin may keep pointing at the old copy, so the user
drags the Applications copy onto the Dock. The mockup moves, opens and closes
nothing. Copy actions show a visible "Copied" for 2 s, and Billing's Overview
has one "Wallet address" row with a copy action.

Open `?screen=chat&review=failed-turn` for an interrupted USDC answer with a
shared-key spending record under review, an unfinished code block and a newer
draft. Use `review=declined-turn` to edit a refused question while keeping a
newer draft in its conversation.

Open `?screen=chat&review=short-wallet&network=mainnet` for a paid turn refused
because the wallet holds 0.20 of the 1.00 USDC channel deposit. Only paid sends
that would open a new channel are refused; a free-model send answers normally.
The failed turn shows the inline shortfall message with a Copy wallet address
button (the address is only copied, never shown), Refresh balance and, once the
balance suffices, Send again; the draft stays in the composer and the app never
navigates to Billing. Add `refresh=checking` for the spinner while the balance
is being re-read, or `refresh=enough` for the refreshed-enough state (2 USDC,
Send again). Add `channels=off` for the automatic-channels switch off state,
where a paid send stops for consent: the turn reports "Automatic channels are
off" and its "Open a channel" action opens an in-chat confirm dialog ("Open a
channel with <seller> for <deposit> USDC?") whose confirm opens the channel and
sends the kept draft; add `channel-dialog=open` to render the dialog already
open. Add `wallet-state=locked` for a locked paying wallet: the turn gives
unlock advice with an "Unlock wallet" action instead of the copy button, and
never asks for a backup. The Settings screen has the matching "Open payment
channels automatically" switch and an editable "Deposit per channel" (1 USDC by
default, 0.01 to 1 USDC) in its own Payment channels section; use `deposit=0.25`
for an edited value or `deposit=2` for the out-of-range error. A valid deposit
edit is kept in the preview state and read by the chat shortfall message and the
send gate, so the same value drives the Settings field, the dialog and the turn.
With `channels=off` the deposit stays visible but disabled.

Settings -> Payment channels also holds one three-way choice, "When a channel
runs out": Continue with the same seller (default), Ask me, or Stop: only use my
open channels. Continue shows an editable "Continue limit" (5 USDC held in all
open channels by default, at least the deposit per channel), and its value is
saved to the same preview state as the deposit. Use `exhausted=ask` or
`exhausted=stop` for the other two choices and `continue=12` for an edited limit
(`continue=0.5` shows the inline error when the deposit is 1 USDC). The Billing
-> Limits screen no longer edits a renewal budget; it shows the choice read-only
with a link to Settings. "Most channels open at once" (1 to 16, default 5;
`max-channels=8`) follows the choice.

Billing -> Channels (`tab=channels`) lists every channel of the buyer's pool,
one per seller: seller, used / deposit, when it ends and its state. `pool=empty`
shows no channels, `pool=several` four open, ending soon and opening channels,
`pool=returning` an ended channel, one returning its deposit and one returned,
and `pool=action` a channel whose return needs SOL for the fee (Recover); add
`review=recover` to open its dialog; the return retries on its own once SOL
arrives, and Add SOL and Try again are shortcuts. A channel whose last payment
is being confirmed shows a help notice with a Learn more link to the docs.
Returned channels stay listed for 24 hours (`pool=returning` includes an older
one that is hidden), and "See all channels in the Explorer" opens the wallet's
explorer.gyblos.com address page. Every open or ending channel offers Close: its
dialog asks the seller to settle now, with the automatic return as the fallback.
Confirming shows Closing… and then the returned amount; add `close=no-answer`
for a seller that does not answer, whose deposit then comes back through the
automatic return. `review=close` opens the dialog for the first open channel,
and `pool=closing` shows a closing, a returned and a no-answer channel. Combine
with `exhausted=stop` for the Stop notice. Without `pool` the tab shows one open
channel.

Honest money messages (proposal, `money-messages.ts`): in chat,
`review=channel-unconfirmed`, `question-repeated`, `payment-not-prepared`,
`seller-model-down` and `no-answer` show a paid turn without an answer, saying
what is known about the charge; `channel-check=failed` blocks sending with the
composer notice, and `screen=models&channel=unknown` shows the same state in the
seller dialog. In Billing, `pool=opening` has only channels that are opening,
`pool=mixed` one open and one opening, and `spent=review` or `spent=unreadable`
explain why Spent has no figure.

In chat, `review=continued` shows the answer with the small note "Continued with
a new 1.00 USDC channel with <seller>" (the deposit comes from settings).
`review=continue-limit` stops and offers Raise limit (Settings) or Ask me;
combine it with `exhausted=ask` to see the in-chat confirmation instead, or with
`exhausted=stop` for the short stop message. `review=stop-current-channel` seeds
the stop fixture on its own. Each setting drives the state, so switching the
choice in Settings changes the message the turn shows.

Settings -> Wallet renders the shipped "Show private key" section. Its dialog
shows the warning beside a red "Hold to show key" button: press and hold it for
1.5 s (pointer, Space or Enter) to reveal a synthetic base58 key (never a real
wallet key) with Copy and Hide; releasing early reveals nothing, and Hide or
closing drops the key. Use `private-key=open` to open the dialog; with
`wallet-state=locked` the row offers "Unlock wallet" and no key is shown. With
`onboarding=new`, finishing the setup reaches the ready screen, which offers the
same reveal as an optional "Show private key".

The preview uses the compact density described in [DESIGN.md](DESIGN.md#density)
with Inter unless `font` is set. Add `density=comfortable` to compare the
previous density.

## Validation and limits

Run `node --import tsx --test "tests/lab/desktop-preview*.test.ts"` for the
fixture, brand, isolation and build checks. Run the repository checks before a
PR. Review all buyer screens at wide and narrow widths, both themes, keyboard
focus, reduced motion, sidebar/context motion and relevant connection/payment
states.

Generated output stays in ignored `dist/`. `source-manifest.json` records the
Git revision, unchanged renderer baseline assets, proposed preview assets and
brand provenance. `dist/desktop` preserves the unchanged renderer build for
comparison; it has no synthetic host and is not a second review app. Old
generated assets may remain after a rebuild; the manifest hashes only the assets
referenced by HTML.

Tests build into a unique temporary directory and remove only that directory.
The build disables Vite configuration-file discovery and environment-file
loading, and exposes no prefixed environment variables.

No native service is started. The page blocks network connections through its
Content Security Policy. No real configuration folder, credential, prompt,
wallet, transaction, seller or payment is read or used. The example free
response has no transaction hash. Data and metrics are illustrative, not
evidence of a working provider or payment. Browser navigation never validates
native window controls, clipboard permissions or operating-system dialogs.

All buyer screens share the preview button standard: filled neutral for ordinary
actions, brand blue for the primary action, and integrated icon controls with a
hover surface and visible keyboard focus. Use a switch for a binary setting and
plain text for selection status. Destructive confirmation uses a separate danger
treatment. Review both themes with `?screen=settings&review=buttons&theme=light`
or `theme=dark`; omit `review=buttons` to inspect the screen.

Every data table in a review screen uses ScrollTable, including short lists. It
owns the accessible scroll region and renders DataTable with the shared header,
separators and spacing. Screens supply the columns, cells and shared pagination.
Pagination controls are 24 px high, with square arrow buttons and content-sized
labels. Keep row-action tooltips short and include the row identity in the
accessible name. Their shared browser implementation adapts the
[shadcn/ui Table](https://ui.shadcn.com/docs/components/table) to the Gyblos
theme. Row actions use named IconButton controls.

Use the shared StatCard inside a StatGrid for summary metrics in the mockup.
Each card shows an icon, label and regular-weight value. Supply the formatted
unit for monetary amounts and the comparison when comparable observations exist.
Equal readings show a neutral 0% pill, including two measured zeroes. A dash
marks an unavailable percentage. Usage compares calendar periods; the USDC
spending cards show no comparison. An unavailable measurement is distinct from a
measured zero.

## Headless screenshots

```sh
pnpm lab:screenshots
pnpm lab:screenshots --screen payments --out /tmp/preview-shots
```

The command builds this preview and captures every screen at 1440 and 720 wide
in the dark and light themes into `<screen>-<viewport>-<theme>.png` under the
output directory (a new temporary directory by default). It drives the same
headless Chrome DevTools session as the layout probes and adds
`Page.captureScreenshot`; no server is needed. Set `CHROME_BIN` when Chrome or
Chromium is not `google-chrome` on `PATH`.

On a loaded machine Chrome can announce its DevTools address seconds before it
answers a connection. When that connection does not open, the tools stop that
browser and start a fresh one, once. Nothing after the connection is repeated.

### Opening status proposal

Open `?screen=payments&tab=channels&pool=several`. Use **Check status** on the
**Opening** row. While it reads **Checking…** the button is disabled. The
default synthetic result returns the deposit. Add `&opening=open` to confirm the
channel or `&opening=unknown` to leave it opening and try again. This
interaction is confined to the preview.

## Welcome credit preview

Open `?screen=payments&funding=ready&welcome=eligible` and choose **View
offer**. Only **Claim** starts the 30 days. Cancel and sign-in grant nothing.
The first 100 eligible GitHub accounts (at least six months old) can each claim
one USD 10 balance shared across Kimi K3, Qwen3.8 Flash, DeepSeek V4.1 Flash and
Qwen4 35B A3B. Only the listed model and node pairs qualify. Select a node ID to
open its seller page in Gyblos Explorer before or after claiming. Other nodes
serving the same model are excluded. The credit never refills or automatically
charges the wallet. A grant does not count as a paying buyer in growth
reporting.

Use `welcome=offer`, `active`, `full`, `young`, `spent` or `expired` to inspect
each state. This synthetic preview resets on reload and contacts no service.

### Vista previa del crédito de bienvenida

Abre `?screen=payments&funding=ready&welcome=eligible` y elige **View offer**.
Solo **Claim** inicia los 30 días. Cancelar o iniciar sesión no asigna crédito.
Las primeras 100 cuentas de GitHub con al menos seis meses de antigüedad que lo
soliciten recibirán un saldo único de 10 USD compartido entre Kimi K3, Qwen3.8
Flash, DeepSeek V4.1 Flash y Qwen4 35B A3B. Solo se admiten las combinaciones de
modelo y nodo indicadas. Selecciona el ID del nodo para abrir la ficha del
vendedor en Gyblos Explorer antes o después de reclamar el crédito. Otros nodos
quedan excluidos aunque ofrezcan el mismo modelo. El saldo no se renueva ni
genera cargos automáticos en la billetera. Recibirlo no cuenta como comprador de
pago en el informe de crecimiento.

Usa `welcome=offer`, `active`, `full`, `young`, `spent` o `expired` para ver
cada estado. Es una simulación local que se reinicia al recargar la página.
