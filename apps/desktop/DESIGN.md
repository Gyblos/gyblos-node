# Buyer desktop design system

The buyer uses one compact visual system across Chat, Models, Plugins,
API keys, Usage, Billing and Settings. A visual state never proves a
payment, model or remote service is available. Render capabilities from the
existing controllers and validated host bridges.

This file owns the visual and interaction rules. What each screen does, the
payment flows and the wallet are described in
[docs/desktop.md](../../docs/desktop.md). Settings opens a live preview of the
shared components (`src/ui/DesignSystem.tsx`); check changes there first.

## Mockup approval before desktop implementation

Develop visual proposals in the isolated browser preview first:

1. Run `pnpm desktop:preview:build` and serve the generated preview as described in
   `lab/tools/desktop-preview/README.md`.
2. Review all seven screens, wide and narrow layouts, both themes, keyboard
   interaction, reduced motion and relevant states. Show the preview to the founder.
3. Wait for explicit approval of that visual proposal and its desktop implementation.
   Saving or publishing a mockup or opening its PR is not implementation approval.
4. Port only the approved shared design to the desktop renderer, then open the app
   and compare it with the approved mockup at the same viewport size.

The desktop uses the primary vortex of brand kit 4.0.0 and the approved palette. The isolated preview supplies example records to exercise the same components. The Electron renderer obtains wallet, key, catalog and spending observations through its existing host bridges.

Failed Chat turns use the shared `Notice` component beside their recovery action. The notice stays with the question in history.

## Shared sources

- `src/theme.ts`: light/dark semantic colors. The primary accent is `#0a28f0`.
- `src/mockup-base.css`: bundled Instrument Sans, GeistMono for technical text,
  and element defaults.
- `src/ui/desktop-design.css` supplies the approved compact geometry, Inter variable font, shared surfaces, interactions and responsive shell. Compact controls use a 6 px radius, menus 8 px, cards 10 px and the content sheet 16 px.
- `src/ui/ui.css`: shared primitives and spacing tokens.
- `src/ui/buyer-design.css`: compact buyer composition, shell motion, shared
  management controls, financial tables and sidebar choreography. Loaded after
  the component foundations so every route receives the same scale.
- `src/ui/window-chrome.css` and `src/window-chrome.ts`: one native window row,
  platform control reservations and shared navigation geometry.
- `src/ui/response-metrics.css`: compact readings, token proportions and cost.
- `UI`, `Form`, `Management`, `Dropdown`, `ScrollTable`, `Pagination` and
  `WorkspaceLayout`: reusable component anatomy. Route components compose them;
  they do not introduce a separate control or page scale.
- The mockup's component catalog (`lab/tools/desktop-preview/DESIGN.md`) also
  lists proposal-only components; they are not shipped until a port is approved.

## Scale and composition

| Role                                | Value                                  |
| ----------------------------------- | -------------------------------------- |
| Interface / supporting text         | 13 / 12 px                             |
| Section / metric text               | 15 / 18 px                             |
| Control / icon                      | 28 / 16 px                             |
| Header                              | 44 px                                  |
| Navigation / collapsed rail         | 224 / 56 px (compact desktop frame)    |
| Context panel                       | 260 px, capped at 40% of its workspace |
| Management / reading column maximum | 1120 / 760 px                          |
| Page inset                          | 24 px; 16 px below 900 px              |
| Section / group / related gap       | 24 / 16 / 8 px                         |

`PageBody` owns scrolling and the outer inset. `PagePanel` and the connection
workspace align to that inset. Internal sections add no second page gutter.
The header owns the route title; do not repeat the same heading or a route icon
in the body. Back and Forward retain chronological screen visits, including
sidebar navigation. Alt+Left/Right follows the same history. These actions do
not replay messages or start payment operations. A new destination clears the
forward history; repeated selection of the current screen is inert.

The titlebar replaces the separate native title and app header. Keep native
macOS traffic lights or Linux caption controls; reserve their space and
make interactive controls non-draggable. Center one route or conversation title.
Connect agents uses an Info action for its context panel, distinct from the left
sidebar toggle. Startup windows retain their existing native chrome. The title
reserves the measured leading and trailing action widths, including notices.

Both side panels are layout columns. Opening either displaces the main content;
closing reverses the same 300 ms easing. The collapsed sidebar retains its icons.
Labels and conversation history fade during motion; hidden interactive content
is inert immediately. Honor reduced motion. Animate only sidebar icons, using
meaningful parts (link halves, strokes, wallet lid, gear and graph), never a
scale-up of the whole glyph. No accordions.

## Controls

Use shared primary, secondary and ghost buttons. Otherwise-transparent body
actions have a subtle outline and surface. Sidebar, header, footer and composer
controls, message actions and dialog close buttons are exceptions: they blend
into their surface and use the
shared hover/focus treatment. Never add a one-off button size, padding or radius.
All controls keep accessible names and keyboard focus; color is never the only
state indicator.

Destructive or irreversible actions, such as Delete or Revoke key, use the red
`BUTTON_VARIANT.DANGER` button. Revealing a secret on purpose uses `HoldButton`:
red, pressed and held for 1.5 s with the pointer, Space or Enter, with a fill
that shows progress and a status line for screen readers. A click or an early
release reveals nothing. `PrivateKeyReveal` keeps the warning beside it, asks
the host, which shows the native confirmation, and drops the key on Hide or
close. The warning text is `WALLET_PRIVATE_KEY.WARNING`, shared with that
dialog. Secret copies, the private key and API key secrets alike, are cleared by
the host after 30 s or when the reveal closes, only while the clipboard still
holds that secret.

The update download shows the native `progress` element with the `pk-progress` class, a percentage line and no buttons until it is ready. "Restart app" is the only action once the update is verified.

Copy fields place a button labeled Copy beside the input, with a specific
accessible name. Keep API keys masked. Host-owned API clipboard operations copy
the current connection without requiring disclosure. Model names stay visible
in the composer. Tools, payment and Thinking use icon-only triggers. Thinking
(`ReasoningDropdown`) offers only the levels the selected model supports and is
absent when it supports none.

Icons come from `Icons`, the only file that imports Hugeicons, at 16 px, or 14 px
inside small controls. A box means the element can be pressed; states are a dot and
text in green, amber, red or gray. Never separate values with a middle dot: use a
comma, a column or space. A table column holds one value, so seller and model are
separate columns, and a model name always carries its `ModelMark`.

## Navigation and screens

The app opens on API keys. The labelled sidebar lists Quick actions, API keys, Connect agents, Models, Usage, Billing, Ways to use, Chat, Plugins and Settings; collapsed, it keeps the icons. Create API key and the welcome credit sit at its foot. The conversation list shows only while Chat is open. Quick actions (⌘K or Ctrl+K) finds a screen, a model or a chat. The titlebar shows the Testnet and Mainnet switch only in Developer mode or while on Testnet. The conversation panel supports search, unread and pinned filters, date groups, and a per-row menu (pin, rename, copy as Markdown and deletion); pinned rows show a pin mark. The bottom status bar opens the node and wallet checklist, shows the available wallet balance (it opens Billing), has a Refresh control that re-reads balances and status, a GitHub icon that reports a bug (main opens the bug form with the app version), and displays the installed version. Updates use host-validated release metadata.

Chat has one transcript and draft. Only user messages
have bubbles, with time, copy and edit actions below them. Assistant responses
use the page background without a model/payment heading. Preserve the Gyblos
progress signal. Each live turn has a keyboard-accessible Activity disclosure. Waiting dots
appear for longer requests and yield to the first visible text. Durations use the local
monotonic clock, including the first nonempty streaming delta when available. Stopping
keeps partial text and open code blocks readable. Activity timings last for the current
app session. Below each answer with text, the actions row starts with the model
that answered (`AnswerModel`: `ModelMark` and the name in muted 12 px text). At rest an
answer shows only its model; metrics and actions appear while the pointer is over the
answer or focus is inside it, touch layouts always show them, and disabled actions
stay at 0.4 opacity. The composer owns model, thinking, tools and the payment control;
USDC chat displays the observed payer balance and chat limit beside the composer.
Until the first balance read settles, and while a check runs, each figure shows a
muted placeholder in the same 8 ch value slot as its value, so the bar never changes
size; a settled read that observed nothing shows Unknown. Editing only
prefills the draft. Navigation and composer selection never submit a chat turn.

While an answer streams, Chat renders it progressively up to 8,192 characters. Above that,
live text stays plain while streaming, so `**`, `##` and code fences stay literal
and no syntax highlighting runs, and the full Markdown render runs once when the
answer completes. Decision for the 2026-12-09 pilot: re-parsing and re-rendering
the whole accumulated answer on every streamed delta is the freeze the desktop
penetration test proved, so the progressive render is bounded. Measured render
cost per delta is about 100 ms at 8 KB and about 170 ms at 16 KB. An answer that
completes above 32,768 characters, or that contains 128 or more list, quote or emphasis markers
in a row, also stays plain text. Links to loopback, private or link-local hosts
show as text, and a link whose text names another host shows the target host in
muted text.

Response metrics uses the model's existing artwork, prominent performance
readings, measured token proportions and a separate cost summary. Unknown
values stay “—”; zero is a known measurement. Buffered replies report observed
round-trip time, never fabricated first-token latency or engine throughput.
Reported token usage is bounded by the buyer policy. x402 cost comes from the already
validated settlement and keeps the actual asset unit. Optional telemetry never
changes payment decisions. Old local conversations remain readable without it.

API keys (`ApiKeysScreen`) is the main task. Without keys it shows the creation
panel (`KeyMaker`): tool, name and limit beside a key card (`KeyCard`) that
previews them. With keys it shows the base URLs and the table (`ApiKeyTable`),
and creation opens in a dialog. The brand-blue primary button (`key-cta`) is
reserved for creating and copying a key. The card's pixel vortex (`Vortex`) is
still under reduced motion. The card never holds the full key, only its masked
preview. Tool logos in the table come from the key's name, so a renamed key can
show the generic one.

Connect agents starts with the coding tool (`AgentTools`), then one panel with its
numbered steps; without a key it leads to API keys. Model is not a connection
form field. Before generation, an explicit lifetime API key spend limit is required;
show key limit, usage and remaining using the shared form and stats primitives.
The key cap is separate from shared-session amounts and has no automatic reset.
An exhausted key stays visible and cannot silently receive a larger cap.
Four named setup guides use the same key and URL; Other tools
shows the Base URL. The full API key can be copied only while
its creation step is open and within 10 minutes after creation; the table and the dialog
from a key's gear button show the masked preview, with no copy or reveal action. Guide selection does not establish a connection. Use the
existing readiness guards: missing authorization leads to Billing, unknown
status stays visible, and invalid/stale connections never gain copy or request
permission through a visual state. Disconnect all tools requires confirmation
and keeps the payment session separate. The context panel contains local access
and fresh shared-session information.

Models uses a searchable list with laboratory artwork, filters, favorites, a
comparison of two or three models and a network-check dialog. The model menu
(`ModelMenu`) has a lab column on its left and one details card beside it, or inside
it when the window has no room, with the lab mark drawn in characters (`LogoArt`).
The page behind it dims slightly. Artwork does not establish availability. Laboratory
artwork everywhere is `ModelMark`: the Explorer's monochrome lab marks, chosen
with `modelFamily` from `@gyblos/protocol/model-family` and drawn as a mask in
the ink color; an unknown family shows its initial on the same tile. Plugins
shows unavailable web services as such, without pretend connection actions.
Settings holds seller and funding preferences, the buyer promo code, Appearance, developer network preferences, the visual-system preview and version information.
An update notice sits in the status bar when a newer release exists; it opens
the release page and never installs anything.

Billing prioritizes the USDC wallet with its public address and funding
availability. Wallet details holds backup and restore (`WalletBackup`,
`WalletRestore`, `WalletSelector`); their dialogs show only fixed statuses and
the host-built recovery file label (folder and file name), never a key, absolute
path or file content. Spending filters do not alter Chat payment state.
Preserve all existing payment-channel and uncertain-payment guards. Visiting
a route or opening a dialog never starts, approves or settles a payment.

Billing groups Overview, Channels, History and Limits. Channels is one table of the buyer's pool (cards at narrow width): the seller label links to the Explorer through the main process, the Model column uses `ModelMark`, and the state is a `Tag` whose in-progress states pass `busy` to show `InlineSpinner` in the tag color. Close appears only on open and ending channels, Recover only on a return that lacks SOL; text buttons in one table column share its width, and card rows without an action keep their cells in place. Usage is its own screen; its table uses archived reply measurements and local session counts. Usage and Billing History share the segmented range tabs 24h, 7d, 30d and All (default 30d): windows roll back from now, and comparisons use the previous window of the same length.
Shared tables preserve tabular structure at narrow widths, scroll internally,
keep their header/identity column visible, and put pagination outside the scroll
region. Reset the page when filtering. Loading/error states hide stale totals.
Detail dialogs preserve linked conversations and full provider references.
Secondary header and toolbar actions use `ActionButton`: an icon and a visible
label that collapses to an icon with the same accessible name and tooltip when
its container is 600 px or narrower.

## Financial accuracy and references

- Incoming funds use green and a plus sign; paid outgoing amounts use neutral
  ink and a minus sign. Pending/review uses amber. Red denotes failures.
- Recorded consumption and authorization limits are not settled payments.
  Unknown or uncertain amounts remain unknown. Keep USD and USDC separate.
- The protected desktop wallet has public metadata but no live balance source.
  x402 uses the selected buyer role wallet, explicitly identified in Billing.
  Its verified per-inference receipts are separate from protected-wallet data.
  Simulated historical replies are never counted as payments.
- Tables abbreviate references and label the column Tx hash for USDC payments. Row-level
  Copy buttons are omitted; details show the full reference and Copy action.
- A real x402 payment record includes its actual transaction hash and
  network. Its abbreviated hash must open an allowlisted explorer through a
  host-owned action. Never accept arbitrary renderer URLs or fabricate a hash.
- x402 authorizes a local Chat budget, reserves before sending and settles each
  response through the existing buyer. Finish closes spending permission, not
  a deferred aggregate payment. Unknown outcomes show review, not a remaining
  balance. Free quotes show no transaction. Unknown test assets use atomic
  units; only the known devnet USDC mint uses the USDC label.
- Local activity dates describe when this device observed the record, not a
  provider transaction timestamp. Saving failure/corruption is visible and does
  not overwrite an unreadable record or retry a payment.

Verify wide and narrow windows, both themes, keyboard navigation, reduced
motion, all connection/payment states and full tables when changing the shared
system. Web review and desktop load the same renderer and styles; example data
belongs only in an isolated visual fixture, never in the shipped controllers.
