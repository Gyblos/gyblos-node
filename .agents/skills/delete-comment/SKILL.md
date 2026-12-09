---
name: delete-comment
description: Audit source-code comments in a repository, group them into logical blocks, route non-prose directives and owned documentation to the right lane, classify remaining prose as tautology, excuse, stale, or decision record, and remove, report, or migrate it. Use when asked to clean up comments, enforce a no-comments policy, or repeat a comment-removal pass.
---

# Delete code comments

Read `AGENTS.md`, `docs/code-standards.md`, the contributor workflow and the PR workflow first. Follow repository ownership, privacy, issue and validation rules. Declare the paths in scope before scanning. If no narrower section is named, use the whole first-party codebase.

## Inventory and classify

1. Use language-aware parsers or the repository comment scanner to enumerate real comments in every source file in scope. Do not count comment-looking text inside strings, regular expressions, templates or generated output. In this repository use `node --import tsx tooling/comments-cli.ts report --blocks --json` and classify logical blocks, not physical scanner fragments. Logical blocks deliberately group only contiguous full-line comments with the same marker; inline comments remain separate audit units.
2. Before prose classification, route blocks that are not ordinary explanatory prose to their owning lane:
   - **Directive or pragma**: semantic input to a tool, compiler, editor or schema system. Change only through the owner of that behavior.
   - **User or operator documentation**: examples, installers, workflow annotations and similar instructions. Move durable content to the owning documentation before deleting it.
   - **Legal attribution**: license or copyright notice. Move it to the repository's legal owner or keep it where attribution is required.
   - **Immutable or generated artifact**: migration or generated content whose rules forbid editing. Handle through scanner scope or an explicit policy exception, never by editing the artifact.
   - **Required dependency justification**: a justification another repository rule requires beside a patch or override. Keep it in that required location while the dependency remains.
   - **Mixed-lane block**: split at lane boundaries before classification. Preserve every non-prose line byte-for-byte; when non-prose and prose share one physical line, treat that whole line as protected rather than editing around the protected text.
3. Review each remaining prose block against the current implementation and nearby tests, contracts and docs. Assign exactly one category:
   - **Tautology**: restates names, branches, return values, or behavior that the code already makes clear.
   - **Excuse**: rationalizes a workaround, fake value, unsafe shortcut, or other hack that should be replaced.
   - **Stale**: refers to removed behavior, old names, superseded decisions or facts contradicted by the current implementation.
   - **Decision Record**: states a durable, non-obvious choice and why it was made or what trade-off it accepts.
4. Do not call a comment stale only because it mentions a legacy format. Confirm the format is no longer supported. Do not label a constraint a decision record unless the choice or rationale is durable and non-obvious.

## Apply the category

- Delete tautology and stale comments without changing code behavior.
- For an excuse, delete the comment and file a focused issue that names the implementation, explains the problem, proposes the replacement direction and lists acceptance criteria. Do not hide implementation work in the comment-removal change. If issue access is unavailable, keep the issue body as a handoff draft and state why it could not be filed.
- Move a decision record into `docs/adr/` (or the repository's established ADR location). Record context, decision, consequences and links to the owning code or public contract. If an ADR already records the same decision, link it and delete the duplicate comment instead of creating another record.
- Remove the source comment after moving its durable content. Do not leave a shortened decision in code.

## Maintain the ratchet

Use the repository's no-new-comments lint rule and per-file source-comment budget. Existing comments are grandfathered only by that checked-in budget. New files have a budget of zero, and `pnpm comments:check` rejects any comment whose text is not in the base version of a changed file.

After deletions, reduce the affected file budgets in the same change. Never raise a budget to admit a comment, add an inline suppression, or move a comment to another file to bypass the rule. A budget rises only when a scanner fix starts counting comments that already existed. Do not broaden the scanner to non-source documentation or ADRs without an explicit policy decision; when the checked-in scanner already includes examples, installers or workflow files, classify their instructions in the user/operator documentation lane instead of treating them as ordinary source prose.

## Report and validate

- Report logical-block counts by lane and prose category, files changed, issues filed or blocked, ADRs created or updated, and scanner comments still covered by the ratchet.
- Estimate removable lines by counting physical source lines occupied by actual comments; distinguish the current cleanup from the full remaining potential.
- Confirm the code diff changes comments and whitespace only. Run the focused comment check and applicable repository validation checks when permitted. Follow `AGENTS.md` for behavior tests, exact counts and skipped checks.
