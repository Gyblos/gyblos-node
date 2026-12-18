---
name: gyblos-docs-sync
description: Keep repository documentation and the public docs site synchronized with product behavior. Use when changing commands, flags, public routes, public data, privacy, buyer or seller steps, output quoted by a guide, or any repository/docs-site documentation.
---

# Gyblos docs synchronization

Read `AGENTS.md` first. It owns the documentation rules; the detailed sources
are `docs/code-standards.md`, `docs/README.md`, `apps/docs/README.md` and the
content tests named below. This skill is a recurring navigation workflow, not a
second source of truth. If it conflicts with those files, they win.

## 1. Decide whether documentation is in scope

Treat repository `docs/` and the applicable public docs-site pages as part of
the same PR when a change affects how the product is used: seller or buyer
commands and flags, public routes, public data, privacy, or seller and buyer
steps. Also check changed output, errors and status values, because public
guides quote them.

Do not put contributor or operator-only procedures on the public docs site,
and do not treat repository internals documentation as a substitute for a
public user guide. `AGENTS.md` owns that boundary.

## 2. Find the owning surface before editing

| Change                                                                | Owning surface                                            | Read first                                                    |
| --------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------- |
| Product architecture, checkout use, contributor or operator procedure | repository `docs/`                                        | `docs/README.md` and the topical page it lists                |
| Public seller or buyer task, reference or privacy guide               | `apps/docs/content/docs/`                                 | `apps/docs/README.md` and the existing page in both languages |
| Repository rule change                                                | `AGENTS.md`                                               | the rule itself                                               |
| Contributor workflow procedure                                        | `CONTRIBUTING.md` or the relevant `.agents/skills/` skill | the owning rule before any procedure                          |

Verify the current behavior in code and tests, and read the existing
documentation that already covers the area before editing. Quote only output
the current code prints, and link to the page that owns a topic instead of
copying its details.

## 3. Synchronize the affected documentation

- Update every affected docs-site page in English and Spanish in the same
  change, including sidebar metadata and content tests when a page is added,
  moved or renamed.
- When new data becomes public or privacy behavior changes, update
  `reference/data-and-privacy` in both languages as required by `AGENTS.md`.
- When output quoted by the seller guide changes, update the guide and its
  pinned content test expectations in the same change.
- Keep repository `docs/` and the public site aligned without duplicating
  detailed ownership: one page owns the procedure or contract, and the other
  links to it.

## 4. Validate the documentation

Run the focused content checks for the area changed:

```sh
node --import tsx --test tests/docs-content.test.ts
node --import tsx --test tests/docs-seller-handbook.test.ts
node --import tsx --test tests/docs-desktop-guide.test.ts
```

Not every change touches every pinned area; choose the focused tests that cover
the edited contract. Then validate the static export:

```sh
pnpm docs:build && pnpm docs:test
```

For a public docs-site page edit, preview the affected pages with
`pnpm docs:dev --hostname 127.0.0.1` as the loopback form of the browser
review `CONTRIBUTING.md` requires; the export tests do not replace that review.

Before handoff, run the local checks and review workflow in `AGENTS.md` and
`gyblos-pr-workflow`; CI on the final head is the merge gate. Report any docs validation that was not
run.

## Editing this skill

The canonical skill lives at `.agents/skills/gyblos-docs-sync/SKILL.md`. Never
edit the `.claude/skills/gyblos-docs-sync` mirror directly. Run
`pnpm skills:check` after changing this skill.
