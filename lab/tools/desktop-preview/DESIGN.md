# Desktop mockup design system

Rules for the isolated web mockup in `lab/tools/desktop-preview`. Approved styles and assets are shared with `apps/desktop`
(see `apps/desktop/DESIGN.md` for the shipped renderer rules and approval gates).

## Sources

| File                           | Owns                                                             |
| ------------------------------ | ---------------------------------------------------------------- |
| `brand.json`                   | Brand palette applied to `src/theme.ts` in the preview build     |
| `preview.css`                  | Preview layout and the preview kit tokens (`--pk-*`)             |
| `views/PreviewKit.tsx.preview` | Shared preview components, imported as `./PreviewKit`            |
| `views/*.tsx.preview`          | Route proposals; they compose shared renderer and kit components |

Views never use raw color values; colors come from theme variables or `--pk-*` tones
(`tests/lab/desktop-preview-kit.test.ts`).

## Surfaces

| Layer               | Dark       | Use                                                                                                                                                                                                                                                                                                                           |
| ------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Page (`--bg`)       | `charcoal` | Route background: an inset sheet with a 1 px border and `--pk-radius-sheet` start corners (16 px in compact density)                                                                                                                                                                                                          |
| Frame (`--pk-side`) | `panel`    | Conversation panel and title bar; rail, status bar and sidebar backdrop use `--pk-rail` (55% frame toward page); the panel has a `--line` left and bottom edge with a rounded bottom-left corner; when the sidebar folds, the panel slides under the rail while the page sheet follows, then the whole frame uses `--pk-rail` |
| Panel (`--panel`)   | `panel`    | Grouped settings, usage panels, tables                                                                                                                                                                                                                                                                                        |
| Raised (`--raised`) | `raised`   | Selected pills, chips, controls on panels                                                                                                                                                                                                                                                                                     |
| Line (`--line`)     | `line`     | 1 px borders and row dividers                                                                                                                                                                                                                                                                                                 |

## Tones

`success` (connected green), `warning` (warm amber), `danger` (error red), `info`
(brand blue) and `neutral` (muted). Use them through `data-tone` only.

| Meaning                               | Tone    |
| ------------------------------------- | ------- |
| Active, captured, confirmed, verified | success |
| Open session, pending authorization   | info    |
| Demo, needs review, unconfirmed       | warning |
| Failed, declined                      | danger  |
| Revoked, voided, free                 | neutral |

## Components

Reuse before you write markup. Each UI need below has one component; a view that
needs it imports it instead of copying its markup or styles. If nothing fits, add
or extend a shared component (in `PreviewKit` for proposals) and add its row here
in the same change. Agents load this through the
[`gyblos-desktop-ui` skill](../../../.agents/skills/gyblos-desktop-ui/SKILL.md).

This table governs the mockup. The preview and desktop share the shipped `Notice`, `AddFundsBody` and `SellerRecovery` components. `CodeBlock`, `DetailSummary`, `Tag`,
`statusTone`, `FilterChips`, `Delta`, `Savings`, `SegmentedBar`, `StatGrid`,
`Panel`, `TableRow`, `AmountEditor`, `CompactAmount`, `PreviewAnswerSkeleton`,
`Switch`, `PreviewFundsDialog`, `PreviewStatusBar`,
`PreviewUpdateButton`, `PreviewReportBug`, `PreviewSkeletonRows`, `PreviewInlineSpinner`,
`PreviewEmptyLine`, `PreviewSectionIcon`, `Kbd`, `PreviewToaster` / `showPreviewToast`,
`PreviewConversationPanel`, `PreviewConversationMenu`, `PreviewChatDetails`,
`PreviewAgentLogos`, `PreviewShortWalletTurn`, `PreviewExhaustedTurn`, `PreviewMoneyTurnNotice`, `previewChannelMoney`, `PreviewContinuedNote`, `PreviewChannelDialog`, `PreviewChoiceCards` / `PREVIEW_EXHAUSTED_OPTIONS`, `PreviewChannelTag` / `previewChannelEnds`, `BillingChannels`, `PreviewFailedTurn`, `previewUsdcDigits`, `previewIcon`, `PreviewCopyButton`, `PreviewUpdateControl`, `PreviewProgress`, `PreviewApplicationsPrompt`, `PreviewDisclosure`, `PreviewReasoning`, `PreviewThinking`
exist only in the preview views until a port is approved; shipped desktop code
follows [`apps/desktop/DESIGN.md`](../../../apps/desktop/DESIGN.md).

In the preview, Delete only hides a conversation in memory. A port must erase
its transcript, draft and archive entry, and keep payment journals and receipts.

| Need                                            | Use                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Not                                                                                        |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Button, icon-only button                        | `Button`, `IconButton` (`./UI`); collapsible header action `ActionButton` (`./ActionButton`)                                                                                                                                                                                                                                                                                                                                                                                                                 | raw `<button>` with its own styles                                                         |
| Destructive or irreversible action              | shipped `Button` with `variant={BUTTON_VARIANT.DANGER}` (red)                                                                                                                                                                                                                                                                                                                                                                                                                                                | a ghost or secondary button for Delete                                                     |
| Reveal a secret on purpose                      | shipped `HoldButton` (`./HoldButton`): red, press and hold 1.5 s with pointer, Space or Enter, fill shows progress, early release reveals nothing; the private key uses shipped `PrivateKeyReveal`, `WalletKeySection` and `OptionalPrivateKey` (`./PrivateKey`)                                                                                                                                                                                                                                             | a confirm dialog before a click, a plain reveal button                                     |
| Chat model menu funds action                    | compact footer actions in the model picker; the composer tab owns the balance                                                                                                                                                                                                                                                                                                                                                                                                                                | duplicated balance rows in pickers                                                         |
| Pick one value from a list                      | `Dropdown` + `MenuItem role="menuitemradio"`                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | native `<select>`                                                                          |
| Pick among 2-5 visible options                  | `FilterChips` (counts) or `PreviewChoiceCards` (visible radio cards with a help line each, `./PreviewKit`) over the shipped `ChoiceCard`                                                                                                                                                                                                                                                                                                                                                                     | ad-hoc pill rows                                                                           |
| Turn a global setting on or off                 | `Switch` in a settings row                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | checkbox or custom toggle                                                                  |
| Text field, label, help, error                  | `FormField` + `FormInput` (`./Form`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | bare `<input>` and `<label>`                                                               |
| Add funds dialog                                | `PreviewFundsDialog` with a `FUNDS_HOST`, opened by `openPreviewFunds(host)`; faucet on Testnet only. The shipped app uses `AddFundsDialog`, titled from the funding network                                                                                                                                                                                                                                                                                                                                 | per-view Add funds modals                                                                  |
| Recover a gone seller's deposit                 | shipped `SellerRecovery` over the synthetic `desktopRecovery` bridge (overview row plus its `Recover deposit` dialog)                                                                                                                                                                                                                                                                                                                                                                                        | per-view recovery buttons or status markup                                                 |
| First-run wallet backup gate                    | shipped `WalletOnboarding` and `BackupReminder` over the synthetic `desktopWallet` bridge (`?onboarding=new\|existing\|unavailable`, `&verify=fail`)                                                                                                                                                                                                                                                                                                                                                         | a separate setup view or per-screen backup prompts                                         |
| Read-only value + action                        | `ValueField` (`label`, `value`, optional `tip`, action as children; `./Form`), such as **Save to** with **Change…**                                                                                                                                                                                                                                                                                                                                                                                          | input and button in separate rows                                                          |
| Copy a value (key, URL)                         | `CopyField` (`./Form`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | input plus a separate copy button                                                          |
| Model answer Markdown                           | `MessageText` (shipped, `apps/desktop/src/ui/MessageText.tsx`) for headings, lists, task lists, inline code, links, blockquotes, GFM tables, rules and fenced code through `CodeBlock`; mid-stream fixtures use the same component                                                                                                                                                                                                                                                                           | raw Markdown text or HTML in a message                                                     |
| Model reasoning section                         | `PreviewThinking` (by message id, between Activity and the answer text), built on `PreviewDisclosure` (collapsed; `Thinking… N s` while live, `Thought for N s` when finished; opens with `preview-reveal`, closes instantly) and `PreviewReasoning` (muted plain text in a region that scrolls; a live turn keeps its newest text in view); the first two are on the design-system screen                                                                                                                   | a native `<details>` with its own text, Markdown in reasoning                              |
| Thinking level in the composer                  | `ReasoningDropdown` (preview view): `Dropdown` + `MenuItem role="menuitemradio"` with only the levels the model declares, named by `previewReasoningName` (Off, Low, Medium, High); Off is the default where the model can turn thinking off; a recounted offer lists Off only; the one-line cost hint shows only where a level above Off exists                                                                                                                                                             | a native select, a level the model does not support, the "On" label for a switch           |
| Output tokens split                             | `DetailSummary` totals (Input, Output) and rows (Thinking with "Billed as output", Answer) in Response metrics, from `previewOutputSplit`; shown only when the provider reported thinking tokens                                                                                                                                                                                                                                                                                                             | a legend-only meter, zero for an unreported count                                          |
| Code, commands, config files                    | `CodeBlock` with `language` and `title`                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `<pre>` or `.ui-code-block`                                                                |
| USDC amount input                               | `AmountEditor` / `CompactAmount` (`./PreviewKit`)                                                                                                                                                                                                                                                                                                                                                                                                                                                            | number inputs with custom steppers                                                         |
| Status or label                                 | `Tag` (`tone`, `dot`), `statusTone(text)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | colored spans, local status classes                                                        |
| Loading balance or figure                       | `ComposerFunding` (shipped): each figure's value sits in an 8 ch slot that loading, loaded and Unknown share; while loading it shows a muted pulse 4.5 ch wide, and reduced motion stops the pulse                                                                                                                                                                                                                                                                                                           | a spinner with "Checking…" text, or a value whose width changes                            |
| Model that answered                             | `AnswerModel` (shipped): `ModelMark` and the model name in muted 12 px text on the answer actions row, below each answer that has text                                                                                                                                                                                                                                                                                                                                                                       | a model heading above the answer, or a name without its lab mark                           |
| Replacement, fallback or warning                | `Notice` (`tone`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | inline warning paragraphs                                                                  |
| Short-wallet failed turn in chat                | `PreviewShortWalletTurn`, rendered by `PreviewFailedTurn` in the transcript (`./PreviewKit`)                                                                                                                                                                                                                                                                                                                                                                                                                 | per-turn funds markup or navigating away from chat                                         |
| Paid turn with no answer in chat                | `PreviewMoneyTurnNotice` (`./PreviewKit`) with the texts and actions of `money-messages.ts`, rendered by `PreviewFailedTurn`                                                                                                                                                                                                                                                                                                                                                                                 |
| Money in channels                               | `previewChannelMoney` (`./PreviewKit`): one reading for the Billing card, its row and the Channels summary; unconfirmed deposits read as opening                                                                                                                                                                                                                                                                                                                                                             |
| Confirm opening a channel in chat               | `PreviewChannelDialog` (`./PreviewKit`), opened from the turn; confirm sends the kept draft                                                                                                                                                                                                                                                                                                                                                                                                                  | per-view channel dialogs or navigating away                                                |
| Payment channel state and list                  | `PreviewChannelTag` (state text such as "Returning 0.42 USDC"; states still in progress show `PreviewInlineSpinner` through `Tag busy`) and `previewChannelEnds` in the Billing -> Channels table (`BillingChannels`); the seller id links to its Explorer page and a Model column shows the shipped `ModelMark` (the Explorer's lab marks, chosen with `modelFamily` from `@gyblos/protocol/model-family`); Close on open and ending channels with a confirm dialog, Recover only when the return lacks SOL | per-row status spans, actions on channels that are closing or returning, an Expired dialog |
| Spending limit reached or channel still opening | shipped `ChannelLimitNotice` (`apps/desktop/src/ui/ChannelLimitNotice.tsx`) in the paid seller dialog: `DetailSummary` totals, a `Notice`, an `AmountEditor` for an inline raise, and Review channels; the shipped `ChannelWaitNotice` for a channel still opening or a request not finished, with Review channels and Check again                                                                                                                                                                           | a close-only notice, or the limit message while a channel is still opening                 |
| When a channel runs out                         | `PreviewChoiceCards` with `PREVIEW_EXHAUSTED_OPTIONS` in Settings; chat states via `PreviewExhaustedTurn` and `PreviewContinuedNote` (`./PreviewKit`)                                                                                                                                                                                                                                                                                                                                                        | separate switches that can contradict each other                                           |
| Detail dialog header and totals                 | `DetailSummary`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | local status/total/key-value markup                                                        |
| Key/value facts                                 | `Facts` / `Pair` (`./Management`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | hand-built `<dl>` grids                                                                    |
| Metrics                                         | `StatGrid` + `StatCard` with `help`                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | custom metric cards                                                                        |
| Explain a number or control                     | `StatCard` `help` / `InfoTip` "?" button (`./Form`)                                                                                                                                                                                                                                                                                                                                                                                                                                                          | long inline help paragraphs                                                                |
| Price change, savings                           | `Delta`, `Savings`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | hand-formatted percentages                                                                 |
| Split totals                                    | `SegmentedBar`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | stacked divs with inline widths                                                            |
| Tables                                          | `ScrollTable` + `TableRow` / `DataCell`, `Pagination`                                                                                                                                                                                                                                                                                                                                                                                                                                                        | raw `<table>` styling                                                                      |
| Empty, blocked or loading section               | `StatePanel`, `EmptyState`, `PreviewAnswerSkeleton`                                                                                                                                                                                                                                                                                                                                                                                                                                                          | one-off placeholder text                                                                   |
| Dialog                                          | `Modal` with `size` `sm` / `md` / `lg` and `origin` `center` / `top` / `bottom` / `left` / `right`, inside `MotionPresence`                                                                                                                                                                                                                                                                                                                                                                                  | custom overlays, fixed widths or per-dialog animations                                     |
| Grouped block, settings card                    | `Panel`, `Section`, settings rows                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | new card classes                                                                           |
| Page and side panel layout                      | `WorkspaceLayout`, `PageBody`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | a second page gutter                                                                       |
| App status, version, new version                | `PreviewStatusBar` (status trigger, version, `PreviewUpdateButton` when the host reports a newer one; read it with `usePreviewNewerVersion`; `PreviewReportBug`, a GitHub icon before the version that opens the bug report form with the version filled in)                                                                                                                                                                                                                                                 | status rows in the sidebar, a toolbar update banner                                        |
| Copy action with confirmation                   | `PreviewCopyButton` (`./PreviewKit`): hover, focus ring and a visible "Copied" for `PREVIEW.copyFeedbackMs` (2 s); `CopyField`, `CopyButton` and the wallet address row use it                                                                                                                                                                                                                                                                                                                               | sr-only status text, or a copy action with no visible result                               |
| App update check                                | `PreviewUpdateControl` in `PreviewStatusBar`: "Update to <version>" only when a newer version exists (no idle check icon); it opens the progress dialog and starts the download, then "Downloading N%", "Update ready" or "Update failed"                                                                                                                                                                                                                                                                    |
| Update download progress                        | `PreviewProgress` (`<progress>` with an accessible label) in the update dialog while the download runs                                                                                                                                                                                                                                                                                                                                                                                                       | a spinner without a percentage                                                             |
| First-launch move prompt                        | `PreviewApplicationsPrompt` (Modal, `?prompt=applications`)                                                                                                                                                                                                                                                                                                                                                                                                                                                  | a native alert or a toast                                                                  |
| Status checklist                                | `preview-status-list` rows in `SystemStatus` (tone icon, label, value, at most one action)                                                                                                                                                                                                                                                                                                                                                                                                                   | separate cards or badges per check                                                         |
| Navigation and chat history                     | `preview-rail` icon rail in `BuyerSidebar` plus `PreviewConversationPanel` (New chat, `PreviewAgentLogos` entry, Pinned and dated groups, search and filter icons, running spinner and unread dot)                                                                                                                                                                                                                                                                                                           | text navigation rows, a permanent search field                                             |
| Conversation actions and details                | `PreviewConversationMenu` (title bar `Dropdown`: pin, rename, copy, delete), the per-row `…` menu on each chat (`preview-chat-more`, the same actions) and `PreviewChatDetails` (context panel with `Facts`)                                                                                                                                                                                                                                                                                                 | one button per action in each row, a second details page                                   |

- `Tag`: status or label with a tinted background; `dot` for live states.
- `Delta`: signed percentage; set `lowerIsBetter` for prices and latency.
- `Savings`: "N% below median" against the median of the paid offers for the
  same model and quantization from sellers online now (`comparableMedian`);
  hidden with fewer than 3 such offers or when not cheaper.
- `SegmentedBar`: one bar split by source with a text legend (the legend carries
  the values for assistive technology).
- Status bar (`PreviewStatusBar`): system status on the left; on the right the
  available wallet balance (opens Billing), one Refresh for balances and status,
  Report a bug on GitHub, then the version.
- `FilterChips`: single-choice filter with optional counts; one Tab stop, arrow keys move.
  `segmented` draws one bordered track, like the explorer range control, for time
  ranges such as 24h / 7d / 30d / All.
- `Tag` `pill`: Free and Paid labels in the model picker; price and seller counts
  use plain `Tag`s on the line below.
- `Tag` and `Badge` share one size across the mockup: 20 px high, 11 px text,
  `--pk-radius-tag` (6 px); picker and flyout tags drop to 18 px.
- Menus (`Dropdown` panels and the seller flyout): 150 ms fade with a 0.95 scale
  and 2 px blur, grown from the trigger side; rows use the control radius
  (10 px) inside the 16 px panel. A trigger's caret turns while its menu is open.
  The caret turn (and the `ui-select-trigger` chevron) animates only without
  reduced motion. Tooltips open with the same popover recipe. In the model
  picker search (combobox), the first match is marked while typing and Enter
  picks it.
- Number fields (`CompactAmount`, `AmountEditor`): 36 px field, value on the left,
  unit, then minus and plus together at the end (24 px steppers).
  Every amount input uses one of them, including the account spending limit.
- `Notice`: one toned line that must stay visible, such as a pinned seller being
  replaced or an answer coming from the free-model fallback.
  The composer context tab keeps its own warning layout for the short-wallet and
  free-fallback states, because it is attached to the composer and carries its
  actions inline. Its figures are the shipped `ComposerFunding`, with the Billing
  overview labels, and show Unknown, never 0, for a part that is not observed.
- Answer actions (`.answer-actions`): 28 px controls with 16 px light icons. On wide
  layouts (900 px and up, with hover) they fade in when the pointer is over the answer
  or focus is inside it; the latest answer keeps them visible. Narrow and touch layouts
  keep them visible. The model label stays visible at rest. Disabled actions keep the
  shipped 0.4 opacity.
- `Switch`: `role="switch"` button for account-wide settings (the buyer
  `config.toml`); the row beside it carries the label and help.
- `CodeBlock`: language label (SHELL, JSON, TOML, TypeScript, Python, Text), line numbers, optional file
  title, highlighted tokens and a Copy button that shows "Copied" only after a
  confirmed copy. Chat fences map through `codeLanguageFromName` in the shipped `code-highlight.ts`.
- Settings rows (`preview-settings-rows`): copy and help on the left, one compact
  control on the right; Save/Cancel appear only after a change.

Compact density adds these shared pieces; each renders the comfortable markup, or nothing, with `?density=comfortable`:

| Need                                 | Use                                                                                            |
| ------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Loading list                         | `PreviewSkeletonRows` with `count`                                                             |
| Inline loading beside text           | `PreviewInlineSpinner` with adjacent text naming what is loading                               |
| Empty list or search                 | `PreviewEmptyLine` with an `icon` and one line of text                                         |
| Settings header icon                 | `Section` `icon` with `PreviewSectionIcon`                                                     |
| Menu or header glyph                 | `previewIcon(size)`: 16 px with a 1.5 px stroke (`bold`) in compact density                    |
| Keyboard shortcut in a menu or label | `Kbd` with `previewShortcut(PREVIEW_SHORTCUT.*)` (`⌘N` new chat, `⌘K` Models; Ctrl+ off macOS) |
| Confirm a save or delete             | `showPreviewToast(text)`; `PreviewToaster` is mounted once by `PreviewStatusBar`               |

Open `?screen=design-system` (Settings → Preview components) to review them all; the compact pieces above appear on their screens.

## Density

Compact density is the default. It sets `data-density="compact"` and Inter (the
`?font=inter` path) unless `font` is given. `?density=comfortable` restores the
previous density for comparison.

- Sidebar, menus, tables and lists: rows of 28–32 px (`--pk-row-height`, 30 px),
  controls of 28 px (`--control-size`) and 13 / 12 px text, including select
  triggers, list and card titles, Settings labels and tooltips.
- Pills (`Tag`, `Badge`) are 18 px with 11 px text; the badge line in the model
  picker keeps its 16 px tags. Text buttons in the content area are 24 px with
  12 px text; switches, the theme switch and dialog buttons keep their own size.
  Title-bar buttons are 28 px
  (`--shell-control-size`). Icon tiles are 28 px with 16 px glyphs, metric icons
  24 px.
- Digits keep the fixed-width `Gyblos Digits` face under Inter as well.
- Headings: 15 px section titles, 16 px page intros and the tool guide; 18 px
  metric values. Chat messages stay at 14 px for reading.
- Cards (metric, settings, payment methods, tables, lists, tool guide,
  limit, tool and application cards) share `--radius-panel`; metric cards pad 12 / 14 px with
  12 px labels. Help and detail text is 12 px. Tool guide steps use 20 px
  markers with 12 px glyphs and a 28 px tool logo. Tool cards stack the
  logo above the name and stretch to fill the row (112 px minimum track), so at
  desktop widths every tool stays in one row while the sheet resizes; narrower
  sheets wrap onto a second row.
- Settings rows, forms and empty states keep 20 px of inner spacing
  (`--pk-comfort-padding`).
- Radii by level: 6 px buttons and inputs (`--radius-control`), 8 px menus
  (`--pk-radius-menu`), 10 px cards (`--radius-panel`) and 16 px for the content
  sheet (`--pk-radius-sheet`).
- Icons in "…" menus, Settings headers and empty states use the 16 px, 1.5 px
  stroke set.
- Hover and focus transitions take 150 ms (none with reduced motion). Copy actions show a visible
  "Copied" for 2 s (`PreviewCopyButton`); code samples keep their own confirmation. Saving or deleting shows a toast. Loading lists show skeleton rows.
  New chat (`⌘N`) and Models (`⌘K`), the desktop app's existing shortcuts, show them in tooltips
  and the conversation "…" menu.

## Type

Instrument Sans for the interface and JetBrains Mono (bundled as `GeistMono`) for
technical values. The preview loads no remote fonts (its CSP blocks network access).
Interface / supporting text 14 / 12 px; tables 13 px with 12 px headers.
`?font=inter` (Settings → Interface font) switches to Inter 4.1, bundled in `apps/desktop/public/assets/` under the OFL, for comparison only.

## Interaction

- Every disclosure animates height and opacity (`preview-reveal`) and is instant
  with reduced motion.
- Radio groups (pills, chips) are one Tab stop with arrow-key selection.
- Dialogs open with focus on their title and return focus to the element that
  opened them; a tooltip appears only on hover or keyboard focus.
- Without native window controls on the left (Linux, macOS full
  screen), the sidebar toggle sits in the rail and Back and Forward start at the
  sidebar content edge.
- Single-row actions in tables are 28 px icon buttons with an accessible name that
  includes the row.
- Text buttons that share a table column have the same width: each fills the
  column, so the widest label sets it; in the narrow card layout they share one
  minimum width.
