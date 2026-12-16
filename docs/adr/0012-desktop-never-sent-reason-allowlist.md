# ADR 0011: Show desktop never-sent refusals by reason from an allowlist

- Status: Accepted
- Date: 2026-12-16
- Owners: Gyblos maintainers

## Context

The buyer marks a refusal as never sent when the question did not leave the
buyer. Desktop Chat showed one generic sentence for most of these refusals, and
an unlisted never-sent code fell through to an interrupted-charge message, which
told the user the final charge was unknown. A remote error text could reach the
screen when the code was not recognized.

## Decision

- The desktop maps each buyer code that can arrive marked never sent to one
  fixed reason. Each reason has one fixed sentence, in
  `apps/desktop/src/never-sent.ts`, that says what happened and what the user
  can do next.
- A code outside that map shows the fixed generic sentence with the static
  reference `BUYER_NOT_SENT_UNMAPPED`. The remote text is never shown.
- Desktop code does not import `packages/buyer`, because the boundary rule
  allows only buyer executables to import it. The free buyer codes
  (`FREE_BUYER_CODES`) therefore stay on the static reference for now. Moving
  those constants to `packages/protocol` is a structural change and belongs in
  its own pull request before they get specific reasons.

## Consequences

- A new buyer code that can be marked never sent needs an entry in the map. The
  catalog test in `tests/desktop-never-sent-reasons.test.ts` fails until it has
  one.
- Until the free buyer constants move, a free buyer never-sent refusal shows the
  generic sentence and the reference code. The reference lets a user report it.
