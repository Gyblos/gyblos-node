# Code standards

Detailed conventions behind the short rules in [AGENTS.md](../AGENTS.md). If the
two disagree, AGENTS.md wins. Lint enforces the rules in the table below;
everything else on this page is checked in review.

Related pages:

- Architecture and ownership: [architecture.md](architecture.md).
- Test policy: [tests/README.md](../tests/README.md).
- Failure diagnostics at lifecycle, HTTP and child-process boundaries:
  [diagnostics.md](diagnostics.md).

## What lint enforces

`pnpm lint` runs ESLint ([eslint.config.ts](../eslint.config.ts) with the local
rules in [tooling/code-standards.ts](../tooling/code-standards.ts)),
`pnpm comments:check`, `pnpm typescript:check`, `prettier --check`,
`pnpm tooling:test`, `pnpm skills:check`, `pnpm boundaries`,
`pnpm node-kit:check`, `pnpm cli-e2e:check` and `pnpm db:check`. Errors fail the
check; warnings are reported and must not grow in a PR.

| Rule                                      | Level | Scope and exceptions                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One declaration per `const`/`let`         | error | All TypeScript.                                                                                                                                                                                                                                                                                                                       |
| `@typescript-eslint/no-explicit-any`      | error | All TypeScript.                                                                                                                                                                                                                                                                                                                       |
| No object-literal `as` assertion          | error | Product, lab and tooling; allowed in `tests/` and `packages/*/test/` for invalid inputs and SDK doubles.                                                                                                                                                                                                                              |
| `@typescript-eslint/no-floating-promises` | error | All TypeScript.                                                                                                                                                                                                                                                                                                                       |
| `gyblos/no-new-comments`                  | error | TypeScript source; comments cannot exceed the exact per-file budget.                                                                                                                                                                                                                                                                  |
| `gyblos/no-process-globals`               | error | `packages`: no `process.argv`, `process.stdout`, `process.exit` or `process.exitCode` through a member read, a destructuring or an import of `node:process`/`process`; app entrypoints own the process. `process.stderr` and `process.env` are allowed. Aliases, `globalThis.process`, `Reflect.get` and dynamic keys are not caught. |
| `pnpm comments:check`                     | error | Every source format, including shell, YAML, TOML, CSS, SQL, JSONC, HTML, SVG, `.tsx.preview` and patches; no new comment text versus the base.                                                                                                                                                                                        |
| `pnpm typescript:check`                   | error | Every tracked file: no `.js`, `.jsx`, `.mjs` or `.cjs` file, in any letter case, outside the exceptions recorded in `tooling/typescript-only.ts`.                                                                                                                                                                                     |
| `gyblos/package-boundaries`               | error | `apps`, `packages`, `lab`: a relative import must not leave its package.                                                                                                                                                                                                                                                              |
| `gyblos/import-extensions`                | error | All TypeScript: relative code imports have no extension; `.json`/`.css` keep it.                                                                                                                                                                                                                                                      |
| `gyblos/version-pins`                     | error | `packages/config/src/versions.ts` must match the dependency pins in manifests.                                                                                                                                                                                                                                                        |
| `pnpm boundaries` (dependency-cruiser)    | error | Layer direction, adapter and app independence, standalone packages, no product import of lab/tests/tooling.                                                                                                                                                                                                                           |
| `pnpm node-kit:check`                     | error | `packages/node/src`: no new `buyer-*`, `seller-*` or `catalog-*` module until step 6; a removed one must be dropped from `tooling/node-kit-baseline.json`.                                                                                                                                                                            |
| `pnpm cli-e2e:check`                      | error | `pnpm cli-e2e:check` covers every `gyblos` CLI command (seller, buyer, top-level) with a CLI E2E test or a reviewed exception; see [CLI E2E coverage](cli-e2e-coverage.md).                                                                                                                                                           |
| Import order (prettier sort-imports)      | error | Checked by `prettier --check`; `pnpm format` fixes it.                                                                                                                                                                                                                                                                                |
| `max-lines-per-function` 80               | warn  | Off for `tests/`, `packages/*/test/` and `lab/`; blank lines and comments are not counted.                                                                                                                                                                                                                                            |
| `max-lines` 400                           | warn  | All TypeScript.                                                                                                                                                                                                                                                                                                                       |
| `no-magic-numbers`                        | warn  | Off for `packages/config`, `constants.ts` files and tests; -1, 0, 1, 2 and their BigInt forms are allowed.                                                                                                                                                                                                                            |
| `gyblos/structure` (short-name denylist)  | warn  | `apps`, `packages`, `lab`: bindings such as `r`, `res`, `req`, `e`, `env`, `addr`, `sig`.                                                                                                                                                                                                                                             |

Review checks the rest: canonical values and derived types, error catalogs,
boundary parsing, naming beyond the denylist and declaration placement.

Never silence a rule, add a baseline or cast to make a check pass. Fix the code
or, if the rule is wrong, change the rule in a separate tooling PR with a test.

## Module shape

- Keep functions focused on one named step. Use descriptive names; `i` and `tx`
  are permitted.
- JavaScript-family code is always TypeScript, including scripts, tooling and
  configuration. Do not add `.mjs`, `.cjs` or `.js` files.
  `pnpm typescript:check` fails when a tracked file has one of those extensions.
  A config a tool cannot load as TypeScript is plain data, such as
  `postcss.config.json`. Rust sidecars follow
  [the stack guide](stack.md#when-to-use-rust).
- Use four import groups separated by blank lines: Node builtins, external
  packages, `@gyblos/*` packages, then relative imports. `pnpm format` sorts
  them.
- Keep declarations near their use; there is no declaration-order rank.
- Create handlers, timers and mutable application state inside lifecycle or
  entry functions, never on import. `tests/entrypoint-inertness.test.ts` and
  `tests/lab/entrypoint-inertness.test.ts` check that executable modules are
  inert when imported.

## Source comments

Do not add comments to source code. The ESLint rule and `pnpm comments:check`
enforce an exact per-file budget in
[`tooling/source-comment-budget.json`](../tooling/source-comment-budget.json).
Existing comments can remain while cleanup is in progress, but a file's budget
must equal its current count. New files start at zero. Reduce budgets in the
same change that removes comments. `comments:check` also compares the comments
of every changed file with the base (`COMMENT_BASE_SHA` in CI, otherwise the
merge base with `upstream/develop` when a fork has it, otherwise
`origin/develop`; untracked files count as new): a comment whose text is not in
the base is new, even when it replaces a deleted one. Release PRs into `main`
from `develop` or a `release/` branch, and pushes to `main`, compare the commit
with itself: every change in them already passed this check on its way into
`develop`, so only the budget applies there. A budget grows only when the
scanner starts counting comments that were already there, such as shell comments
after escaped quotes, `.tsx.preview` views or lines a dependency patch adds;
heredoc bodies are data and are not counted.

Delete tautology and stale comments. Delete excuse comments and file an issue to
replace the workaround. Move durable, non-obvious decisions to
[`docs/adr/`](adr/README.md), then delete their source comments. Use the
[`delete-comment`](../.agents/skills/delete-comment/SKILL.md) skill for a
repeatable audit.

```ts
// Do: preserve order and give each declaration a name.
const request = prepareRequest();
const ceiling = priceRequest(request);
// Avoid: const r = prepareRequest(), c = priceRequest(r);
```

## Canonical values and derived types

Application-owned discrete values shared by runtime behavior and type contracts
(error codes, evidence fallbacks, statuses, case identifiers) have one canonical
definition: named constants or an `as const` catalog in the owning package's
`constants.ts`, or in a `*-constants.ts` module that owns one concept.

- Derive the type from those values with `typeof`, indexed access or `keyof`.
  Runtime producers, comparisons and assertions import the constants; type
  declarations import the derived type. TypeScript types are erased and supply
  no runtime value.
- Do not repeat a raw string in a type union and its runtime uses. An inline
  literal union is type-safe but is not a single source, even with only one
  runtime producer.
- Example: define `INFERENCE_EVIDENCE_CODES.ASSERTION_FAILED` once (in
  `lab/harness/src/constants.ts`), derive its type, and use the imported member
  when recording an assertion failure. Do not write `'ASSERTION_FAILED'`
  separately in the evidence union and the catch handler.
- Keep ownership: lab evidence diagnostics belong to `lab/harness`; payment port
  codes (`PAYMENT_ERROR_CODES`) belong to `protocol`, and x402 diagnostics to
  `payments-upto`. Do not widen a closed contract to `string` or use casts or
  `any` to bypass it.
- Search for an existing canonical value before adding one. Do not borrow a
  constant from an unrelated concept because its value matches (an HTTP status
  is not a character limit).
- Raw literals remain fine in the canonical definition itself, descriptive
  messages, private values with no shared contract, and external Node, SDK or
  protocol identifiers with no exported constant. Prefer an upstream exported
  constant; do not copy an external error catalog into an owned union.
- Valid typed test inputs and contract-selection predicates use canonical
  members. Independent expected wire values, deliberately invalid inputs and raw
  external or historical fixtures may stay literal so tests detect contract
  changes. Do not cast invalid owned values in valid fixtures.

## Config and constants

`packages/config` holds operator-changeable values (ports, limits, timeouts,
relays, index URLs) and the local home layout. The `config/src/home*.ts` files
are the only modules that build local paths (`config/src/paths.ts` holds HTTP
routes, not file paths). Fixed operational values live in the owning module or
its `constants.ts`; config is not a place for unrelated constants. Dependency
versions come from manifests and the lockfile.

## D1 migrations

The Cloudflare Workers with D1 (`apps/discovery-index`,
`apps/metrics-collector`, `apps/free-credits`) declare their tables once in
Drizzle (`src/schema*.ts`). Migrations are generated with drizzle-kit from that
schema: `pnpm index:db:generate --name <change>`,
`pnpm collector:db:generate --name <change>` or
`pnpm credits:db:generate --name <change>`. Never write migration SQL by hand,
never edit or rename a migration that has been applied, and apply migrations to
the remote databases only with founder approval. The hand-written `0001`–`0007`
files of `apps/discovery-index` and `apps/metrics-collector` predate drizzle-kit
and stay byte-for-byte unchanged. `apps/free-credits` sets `breakpoints: false`
in its drizzle config: its generated SQL has no statement-breakpoint markers,
because the comment policy rejects their comment-like lines, so each migration
is one file of statements.

Commit the generated `.sql` file together with `migrations/meta/` (journal,
snapshot and `_sha256.json`). The generate scripts record each new file's
SHA-256 once in `_sha256.json` (`tooling/d1-migrations.ts`); recorded hashes are
never rewritten, so editing any existing migration fails the tests, because
Wrangler would never re-apply it. `pnpm lint` runs `drizzle-kit check`, and
`tests/drizzle-migrations.test.ts` fails when `schema.ts` changed without a
generated migration. Schema checks inline their values (`.inlineParams()`),
since a bound parameter would be written to the migration as `?`.

The single exception to generated SQL is a data-only change (an `UPDATE`,
`DELETE` or backfill that drizzle-kit cannot derive): create it with
`pnpm index:db:generate --custom --name <change>` (or the collector or credits
script), so drizzle-kit numbers and journals it, write only data statements in
its body, then run `pnpm db:hashes` to record it. It is reviewed like code, and
a test rejects schema statements (`CREATE`, `ALTER`, `DROP`) in it. Schema
changes are always generated.

- Tables created by generated migrations are ordinary rowid tables; Drizzle
  cannot declare the `WITHOUT ROWID` layout of the hand-written baseline tables.
  A change that makes drizzle-kit rebuild a baseline table is rejected by a test
  and needs a founder decision.
- Never run `drizzle-kit push`, `pull` or `introspect` against the D1 databases:
  they would rebuild every table and drop `WITHOUT ROWID`. The configs carry no
  credentials. Only `generate` plus `wrangler d1 migrations apply` change D1,
  and `--remote` only with founder approval.
- Migration hashes in `_sha256.json` are taken over LF-normalized text, so a
  Windows checkout records and compares the same value.
- `collector_envelopes` enforces `(uploader_node_id, nonce)` with the inline
  `UNIQUE` of `0001`, but the drizzle-kit snapshot records it as a named index
  `collector_envelopes_uploader_node_id_nonce_unique`. Removing or changing that
  `unique()` in `schema.ts` would generate a `DROP INDEX` that fails on D1,
  because the index does not exist there. Change it only through a hand-reviewed
  table rebuild approved by the founder.

## Errors and external boundaries

- New package errors use typed codes from their owning catalog. Plain `Error`
  belongs at executable CLI boundaries. Preserve external SDK error identity and
  propagation.
- Parse external JSON as `unknown`, then validate shape, bounds and trust at the
  boundary. A TypeScript annotation or assertion is not runtime validation.
- Prefer a typed variable or `satisfies` for constructed objects, never an
  object-literal `as` cast.
- Await or return promises. Use `void` only for intentionally detached work
  whose error semantics are understood. Do not swallow errors to satisfy lint.

## Legacy debt

These rules apply to new and modified contracts; existing code is not migrated
automatically. Check producers, types, comparisons and assertions together when
you touch a contract, and report remaining gaps accurately.

- Existing uncoded errors and legacy parsing keep their behavior until a
  separately reviewed behavior change. Do not silently tighten accepted input or
  change error precedence during a refactor.
- Retained legacy fixed config values need not move during unrelated work.
- Existing lint warnings are tracked debt; see
  [What lint enforces](#what-lint-enforces).

## Documentation

- Every page of the public docs site (`apps/docs`) has an English and a Spanish
  file, updated together with the same sections and identical code blocks. A
  change to output that the seller guide quotes updates the guide in the same
  PR. `tests/docs-content.test.ts` checks both.
- State only what the current code does, and link to the single page that owns a
  topic instead of copying it. `tests/docs-content.test.ts` checks that a
  `docs/*.md` page quotes the pinned version of a stack dependency it names
  (including `Node.js` and Semgrep), and that every `pnpm` script, `GYBLOS_*`
  variable, `/v1` route and `gyblos` flag it quotes is defined in the code.
  `tests/docs-links.test.ts` checks that every relative link and quoted
  repository path in `AGENTS.md`, `docs/` and the skills resolves, and that
  every docs page is reachable from `docs/README.md`. The repository docs index
  is [docs/README.md](README.md).
