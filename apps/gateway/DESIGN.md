# Gateway console design system

This file owns the visual and interaction rules of the browser console in
`src/web`. What each screen does is described in
[docs/gateway.md](../../docs/gateway.md). The console shares the brand accent
and general rules of the
[desktop app](../desktop/DESIGN.md) and the
[Explorer](../explorer/DESIGN.md), but not their scales: each app owns its own.

A screen composes the shared components. It does not bring its own control size,
color or table.

## Shared sources

- `src/web/styles.css`: color and radius tokens. Components use the tokens, not
  raw palette classes or hex values.
- `src/web/base.css`: bundled Inter and JetBrains Mono, and element defaults.
- `src/web/console.css`: page layout and figure cells.
- `src/web/panels.css`: the sign-in page.
- `src/web/components/ui`: shadcn primitives over Base UI. Screens use these
  instead of a raw `button`, `input`, `select` or `table`.
- `src/web/common.tsx`: `PageHeader`, `Icon`, `IconAction`, `Copy`, `Snippet`,
  `Modal`, `Confirmation`, `Notice` and `Loading`.
- `src/web/DataTable.tsx`: every record table. `src/web/ModelMark.tsx`: every
  model name shown in a table.

## Scale

| Role                                | Value                                       |
| ----------------------------------- | ------------------------------------------- |
| Body and button / supporting text   | 14 / 13 px                                  |
| Card title / small notes            | 15 / 12 px                                  |
| Control height                      | 36 px; 28 px in dense rows, 24 px in tables |
| Icon                                | 18 px, or 14 px beside small text           |
| Radius: control / card              | 8 / 12 px                                   |
| Page maximum width                  | 1248 px                                     |
| Gap between sections, wide / narrow | 24 / 18 px                                  |

The console has one light theme. Inter sets all interface text; JetBrains Mono
is only for code, URLs, keys and identifiers. Figures use tabular numbers.

## Buttons and links

- Every action is a `Button`, or a link styled with `buttonVariants` when it
  changes the route. Combine its classes with `cn`; without it the outline border
  is lost.
- Never add a one-off button size, padding or radius. The sizes in `button.tsx`
  are the full list, and `tests/gateway-tables-ui.test.ts` checks it. Width may
  change, for example to fill a form.
- A view has one `default` (blue) button for its main action. The actions beside
  it are `outline`.
- `github` changes only the color of the sign-in button, not its size.
- `destructive` is for actions that cannot be undone, such as revoking a key, and
  always goes through `Confirmation`.
- A text link takes the reader to related information, such as documentation. The
  `link` button is for a minor alternative, such as canceling sign-in.
- An icon-only button is an `IconAction`, which supplies the tooltip and the
  accessible name.

## Tables

- Use `DataTable`. It supplies the title, search, sortable headers, the row count,
  rows per page and the pager. Add a filter when the rows have clear groups.
- A model name always carries its lab mark through `ModelName`. An unknown lab
  shows its initial on the same tile.
- Never separate values with a middle dot. Use a column, a second line, a comma
  or a space.
- Numbers align to the right. An unknown value is "—"; zero is a known value.
- On narrow screens, hide secondary columns or move their value under the
  identity. The page never scrolls sideways.
- Use a `Badge` for a state or a payment type. The words carry the meaning; the
  color only supports it.

## Text

- Say something once. Do not repeat the page title in a card, or describe what a
  title or a control already says.
- Keep a sentence only when it changes what the reader does: a cost, a limit, a
  deadline or something that cannot be undone.
- Write short, direct English. Name an action with a verb and its object, such as
  "Create API key".
- An error says what happened and what to do next, in a `Notice`.
- Amounts use their real currency. Never present welcome credit, account credits
  and provider billing as one balance.

## States and access

- Loading, empty and error states use `Loading`, `Empty` and `Notice`. Hide stale
  totals after a failed read.
- Keyboard focus is always visible, and every control has an accessible name.
- A full API key is visible only when it is created. Everywhere else it is masked.
- Check each change at 1280 and 390 px wide.

## Proposed, not shipped

These rules describe a visual proposal that is waiting for approval. The console
does not follow them yet. Move each one to the section it belongs to in the change
that implements it, or delete it if it is rejected.

- **Actions:** an action that creates, connects or claims something is always a
  button, never a text link. Overview still shows some as links.
- **Headers:** a table or card header has only a title. A page header has a
  description only when it meets the rule in [Text](#text).
- **Code:** one light block for all code, with colors, a header that names the
  file, line numbers and a copy button. A one-line command has no header or
  numbers. The copied text is exactly the displayed code, without line numbers.
- **Gyblos URL:** one labeled field for each base URL, with the host emphasized,
  the path in blue and its own copy button. Show the OpenAI and the Anthropic base
  URL separately, because only the first ends in `/v1`.
