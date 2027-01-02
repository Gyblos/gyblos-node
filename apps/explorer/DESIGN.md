# Explorer design contract

This file is the operative design source for `apps/explorer`. It defines how the
public metrics Explorer uses Gyblos tokens, BoardUI primitives, compact data
typography, motion and chart semantics. `design/boardui/README.md` remains the
catalog of evaluated upstream BoardUI components; this file governs the shipped
Explorer and the published components in `components/board`.

The contract is intentionally compact. The Explorer is an evidence-first
network dashboard, not a marketing page: exact values and coverage states come
before decoration, and motion exists to clarify state changes rather than to
entertain.

## Foundations

### Color ownership

Gyblos base tokens live in `app/globals.css`: `brand-blue`, `mark` (the brand
symbol), `signal`, `chart`, `free`, neutral surfaces (`bg`, `panel`, `raised`,
`line`, `edge`, `shade`), text (`ink`, `muted`, `dim`) and result tones
(`money`, `good`, `bad`). `signal-ink` and `free-ink` are the readable text
steps of their tone, and `signal-soft` and `money-soft` the quiet fills behind
an icon. BoardUI semantic tokens in `boardui/styles/tokens.css` map upstream
component roles onto those values. Published registry items must keep both
mappings complete, including the type scale and the font families needed to
reproduce the design; `tests/explorer-public-copy.test.ts` compares them.

Use semantic tokens only. Component source must not introduce raw palette
classes, hex or OKLCH literals, or `dark:` color overrides. Dark mode is owned
by the token layer.

`signal` is a restricted interaction accent. It may be used for focus rings or
outlines, selected states, small status indicators, the top navigation loader,
the fill of a primary action button and other short-lived interaction
affordances. It is not body text, heading text or a general-purpose link
color. Chart marks use `chart`, even when the chart token intentionally
resolves to the same blue.

Usage has two sides with one color each everywhere: paid is `chart` (blue) and
free is `free` (violet). `free` marks nothing else. A legend or a word always
names the side, so color is never the only cue.

The token layer may map a component border role onto a text tone such as
`dim`; component source still references only the semantic border token.

`money`, `good` and `bad` are semantic result tones, not decorative accents.
Only what a seller earns (Paid out, Paid to sellers, Received) and the output
price rank use `money`;
every other amount uses the text color. Positive and negative operational states use `good`
and `bad` only when the direction of the outcome is clear.

### Typography

The Explorer has one type scale of five sizes, defined in the `@theme` block of
`app/globals.css`. Component source uses these utilities and no other size, and
sets weight to regular or `font-medium` only.

| Role                                            | Utility     | Size and line |
| ----------------------------------------------- | ----------- | ------------- |
| Page title, figures of a strip                  | `text-xl`   | 20/28         |
| Address or node ID as a title, strip on phones  | `text-lg`   | 17/24         |
| Section title, brand name, calculated cost      | `text-base` | 15/22         |
| Everything else: tables, controls, labels, text | `text-sm`   | 13/20         |
| Table headers, chart axes, small notes, footer  | `text-xs`   | 12/16         |

`text-sm` is the body size, so a component normally sets no size at all. Two
sizes fall outside the scale: the 16 px search field on phones, which stops iOS
from zooming the page, and the smallest letters and labels of a chart or the bottom bar. The
upstream composite utilities of `boardui/styles/typography.css` stay inside the
vendored BoardUI source.

Figures use Instrument Sans with tabular numbers. The monospace font is only for
what people compare character by character: addresses, node IDs and signatures.
Exact values outrank visual approximation: a chart may simplify an axis, but its
headline, readout or table must carry the exact value.

### Surfaces

The Explorer uses compact `rounded-lg` surfaces rather than upstream marketing
cards, and a panel never sits inside another panel. Shared surface roles are centralized in `components/board/styles.ts`:

- `panel`: a borderless surface for charts, figure strips, tables, lists and
  unavailable states, separated from the page by tone alone.
- `control`: a compact bordered input-like control.

Do not invent one-off combinations for these roles in new product code. If an
existing component needs a different emphasis, adjust the named surface role or
document the exception here.

Radius follows the same role scale everywhere: surfaces are `rounded-lg`;
interactive controls, large marks and floating chrome (select popovers, the
search results, tooltips) are `rounded-md`; and
elements nested inside a control (the options of a segmented control, menu
items) plus small non-interactive tokens (chips, pills, small logo marks) are
`rounded-sm`. A button never drops below the control radius no matter how
small it is; off-scale values such as `rounded-xl` or `rounded-2lg` do not
appear in product controls. Narrow geometric marks (chart bars) may keep a
smaller functional radius.

Surfaces carry no outer border: separation is tonal (`panel` on `bg`,
`raised` inside `panel`). Controls keep their `border-line` affordance and
table rows keep their internal separators.

## Interaction states

Hover color transitions use `transition-colors` and about 150 ms. Pressed
states are a color step, never scale. Disabled controls use the semantic
disabled text/background tokens, keep `cursor-not-allowed`, and must handle both
`disabled` and `aria-disabled` when the primitive supports both.

Keyboard focus must always be visible. Dense controls use a 2 px `signal` ring
without a large offset; icon-only or inline help buttons may use a 2 px `signal`
outline with a small offset so the shape remains visible outside the control.
Focus treatment must not rely on a subtle text-color change alone.

Plain anchors are owned by the base-layer `a:focus-visible` outline rule in
`app/globals.css` and need no focus classes. The rule lives in `@layer base`
so an anchor control that needs the dense ring can suppress it with
`outline-none` and paint the ring alone; unlayered, the rule would override
every utility and double the indicator. Never combine `outline-none` with
`focus-visible:outline-*` utilities in one class string: in Tailwind v4 the
outline style variable stays `none` and the focus outline never paints.

Controls share one coarse-pointer height: every interactive control —
selects, segmented controls, pagination, sort headers, the search field, select
option rows and text buttons — is 32 px (`h-8`, `size-8` or `min-h-8`) on
coarse pointers, so a filter, a navbar select and a pager never read as
different-sized controls. A segmented control measures 32 px with its border and
the gap around its options, which are 26 px high, for every pointer.
Precise pointers keep their compact sizes through the `pointer-fine:` pattern
at any window width: density follows the pointer, so a narrow desktop window
renders the same compact controls as a wide one. Sized controls stay above the
WCAG 24 px minimum; pure icon triggers may collapse to their glyph on precise
pointers.

Icons come from Hugeicons (free set, Stroke Rounded) and nowhere else, except the
brand, the robots and the lab and network marks. `components/icons.ts` names
each one for what it stands for in the Explorer, so a thing has one drawing on
every page, and `components/facts.ts` pairs each figure or fact with its own;
only a published `components/board` or `boardui` file imports a drawing directly.
`components/board/icon.tsx` draws it at the size and weight of the text beside it.

An icon goes before the name of a page, a figure, a fact, a kind of transaction,
an action or a state, and after the name when it shows where a link or a pager
button leads. It replaces the name only where the drawing is known by itself:
the copy, close and phone search buttons, the GitHub mark of a verified seller
and the GitHub and X links, which carry the name for assistive technology.
Section titles have none, a table header has only its sort arrow, and the
options of a segmented control are words only. The header's page links, figure
strips, facts and the cost calculator drop their icons on narrow screens, where
the name needs the room.

The header carries, in order, the brand, the page links, one wide search field
and the network. Below `md` the page links move to a bar fixed at the bottom,
each with its icon and label, and the search field becomes an icon button that
opens the same search over the page. There is one search in the whole
Explorer; Command-K or Ctrl-K opens it. The brand is the official Gyblos symbol
(`components/brand-mark.tsx`, from the approved brand kit) beside the name: brand
blue on light, white on dark, never under 16 px, with no effect or distortion.
The footer repeats it before its name under the same rule.

One soft highlight marks the selected option of a segmented control, a metric tab
or a page link, and slides to the next one (`SlideHighlight`). Inside a segmented
control the gap between the highlight and the border is the same on all four
sides. Selection never changes the size or weight of a label.

React Aria keyboard, focus and screen-reader behavior is part of the design.
Do not replace it with native-only shortcuts or hand-built popups.

## Titles, figures and states

These rules make every page read as one product. Shared components apply them;
a page never restates them with its own markup.

- A list page is titled exactly like its menu entry (`PAGE_LINKS`), with the main
  count beside it. The home page keeps its title for screen readers only. A detail page uses
  `DetailFrame`: a large mark, then the name of its list as the only link back,
  then the title. A section title never repeats the page title, and a section
  links to its full list through `Section`'s `more`.
- The controls of a page title stand at its right; when they do not fit beside it,
  they go under it and start at the left.
- One range drives the whole page, in the page title or beside the first section
  it changes. A section never has its own range.
- Money, prices, counts, percentages, times and speeds are written by the
  functions in `lib/figures.ts` and by `Price` and `Amount`, so one figure reads
  the same everywhere. A price is per million tokens and zero reads "Free"; the
  unit goes beside the section title, never in the column name. An unknown
  value is a dash (`NONE`), never a zero, and `≥` marks a lower bound.
- `Sides` shows paid and free side by side at one size, paid first, each with the
  mark of its side. A figure is never cut: when both do not fit on one line, free
  goes under paid.
- The bars of a histogram are named by the edges between them (`edges` in
  `BarChart`), with the unit on the last one. A bar with no upper
  bound has no label after it, and the readout of a bar names its whole range.
- Text is never separated with a middle dot. Use a comma, a word, more space or a
  second line; a browser tab title uses "|".
- A lowest price among sellers is written "from" when another seller charges more.
  A total of on-chain money or channels with periods missing is a lower bound
  (`≥`) or, when it adds up to zero, a dash (`floorFigure`). Requests and tokens
  count what the receipts captured; the periods nobody measured are a dash in the
  chart and the table.
- "Paid to sellers" and a seller's Payments say up to when payouts were read
  ("Payouts read up to 20:31") while a payment channel can still pay: `CardNote`
  in the legend's place of the card, or the note of the `Section`. With every channel paid there is no note.
- One thing has one name: Deposit, Top-up, Settled, Close requested, Closed, Paid
  out, Rent returned, Fees, Back to buyer, Paid to sellers, Received, Success,
  First token, Buyer wait, Tokens/s, Context, Node ID. Fees adds the Gyblos fee and the
  program fee; only the split of one payout shows them apart.
- `ChannelJourney` draws a payment channel as its transactions in order, with the
  time between them on the line: side by side from `lg` with up to four steps, one
  under the other below it or with more steps.
- The 95th percentile appears only on a seller or model page.
- Tables are `DataTable` with 20 rows per page. A table with no rows is
  `EmptyPanel`: one sentence, without header or pager. A table that fits one
  page has no pager.
- "Credits" in a small neutral chip (`WithCredits`) after the name marks an offer
  whose seller signed that it accepts Gyblos credits, or a model with at least one.
  Without a valid declaration nothing is shown, because unknown is not a refusal.
  On phones the row's detail line says it instead.
- An offer price is a value and the day it started ("Same price since"), not a
  chart.
- No help buttons and no explaining paragraphs: a figure that needs a paragraph
  gets a better label, and the public guide explains the rest.
- A source that cannot be read renders `Unavailable`: "Source unavailable." and a
  Try again button. A catalog that could not be refreshed renders `DatedNote`
  ("Sellers and models as of"). The uptime monitors look for both texts
  (`docs/public-service-alerts.md`), so they stay.
- A page that does not exist uses `MissingPage`: the page frame, the reason, its
  list and, where the item may live there, the other network.

## Motion and loading

Motion follows the BoardUI language: fast, subtle and consistent. Interface
state changes are normally 100-200 ms; data entrances may take up to about
360-400 ms. Entrances combine opacity, a small scale or blur where appropriate;
exits are faster than entrances. Press feedback is a color step, never scale.
Every keyframe animation and transition introduced for the Explorer must be
disabled or reduced under `prefers-reduced-motion: reduce`.

Each section streams on its own. The first time, `Waiting` holds its place: one
quiet panel of about the final height, without fake rows. When a filter, a
range or a page changes, `QueryRegion` keeps the old content in place, dimmed
and marked `aria-busy`, until the new one arrives. Do not add spinners or
skeletons. The top loader remains thin and spinnerless. The one exception is the
refresh arrow beside "Updated" and in "Try again", which turns only while the
page reads new data.

Figures roll to their new value with `Flow` (NumberFlow) and bars grow from the
base line or change height. Movement always answers something the reader did or a
value that changed; the only idle movement is the occasional blink of the seller
robots and the refresh arrow, once per automatic refresh.

Range, metric and other query controls should acknowledge input immediately
while navigation is pending. This optimistic selection is only control feedback:
the URL and server-rendered data remain authoritative, and browser history,
deep links and back/forward navigation must continue to restore state.

## Charts and data meaning

Charts are evidence visualizations. They must answer a product question and
preserve the public data contract.

- Free and paid sides are never summed. One chart shows both side by side for
  each period on one scale. The short bars inside a metric tab are the only
  stacked ones: they carry no scale and no figure.
- A chart is a `BarChartCard` with a `BarChart`: thin bars, at most three grid
  lines, the highest bar labeled, and one readout that follows the pointer, a tap
  or the arrow keys.
- `null` means no observation, pending coverage, truncated source coverage or
  unavailable data according to the point's detail. Zero means an observed zero
  on a final covered day. They must be visually distinct.
- A zero value must not be drawn as a positive-height bar. Use a baseline tick
  or equivalent zero mark; missing observations use the established dotted mark:
  2 px dots with 2 px gaps across the period, up to 18 px wide. The dots are a
  gradient, because Chrome draws a short dashed border as a solid line.
- Count axes use integer ticks. Monetary axes are visible, compact and labeled
  in USDC; atomic units are converted for visual scale while exact labels retain
  full precision.
- A change in visual scale must not change the exact headline, hover/focus
  readout, detail text or table value.
- Success is completed divided by completed plus failed: a request the buyer
  cancelled says nothing about the seller. The metrics collector's own
  `successRate` also counts cancelled ones, so the Explorer computes its own.
- A ranking shows at most five rows and is never presented as a total.
- Time axes must be honest. Daily series start each day at midnight in the chosen
  zone (the whole UTC hour holding local midnight in off-hour zones), except the
  first day of a rolling window, which starts with the window and says from when;
  figures published only per complete UTC day use UTC days and say so.

## Responsive and review requirements

Below `md` a table becomes a list: each row keeps its mark, its name, one line
of detail and its main figure, and links to the page with the rest. No table
scrolls sideways. Between `md` and `lg` a table hides its `wide` columns. Figure
strips show two columns on phones, metric tabs are two by two, and paired
sections stack below `lg`.

The Explorer must fit without global horizontal scrolling from 320 px. Touch
targets, keyboard inspection of charts, Escape behavior and browser history are
part of visual acceptance.

Visual review covers light and dark themes, desktop and mobile widths (at least
390, 768 and 1440 CSS pixels, plus 320 when navigation or tables change),
loading/pending states, empty and unavailable states, reduced motion and
keyboard-only use. Physical iOS and Android behavior is not claimed unless it
was actually tested on those devices.

## Registry and reuse

Reusable Explorer components live in `components/board` and are published
through `registry.json`. Use those components or the installed BoardUI
primitives instead of hand-building lookalikes. Registry changes must preserve
the dependency closure, version pins, theme tokens and font mappings needed by
an outside consumer. Font mappings carry in-variable fallbacks, so a consumer
without the explorer's next/font variables still resolves a sane stack.

When a visual rule changes, update this file in the same change. Do not keep a
second conflicting design source in component comments.
