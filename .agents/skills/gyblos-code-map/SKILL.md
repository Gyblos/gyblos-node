---
name: gyblos-code-map
description: Where code goes in gyblos-node and how to add a package. Use when creating, moving or splitting a module, adding a package/adapter/app, deciding which package owns a value or type, or when a boundaries/lint check fails with "Unmapped source package" or an adapter/app independence rule.
---

# Gyblos code map

The binding rules are in `AGENTS.md` (Layers and ownership, Hard rules) and the
style details in `docs/code-standards.md`. This skill only helps apply them. If
they disagree, `AGENTS.md` and `tooling/boundaries/config.ts` win.

`docs/architecture.md` is the inventory of record for packages, apps and
top-level workspaces; the examples below illustrate layer decisions and are not
a complete inventory.

Write repository paths from the repository root
(`packages/core/src/seller-selection.ts`), never relative to a package or a
skill: the drift check in `tests/docs-content.test.ts` rejects a quoted
repository path in `AGENTS.md`, `tests/README.md` or these skills that does not
resolve from the root.

## 1. Pick the layer (first match wins)

1. Bytes on the wire, signing domains, record/offer shapes, parsers, golden
   vectors? -> `packages/protocol` (no imports of other workspaces, no SDKs, no
   fs). Changing an existing wire value needs a new protocol version, not a
   refactor.
2. Pure decision over protocol values (pricing, metering, offer trust, quote
   creation/acceptance, control admission, seller selection)? ->
   `packages/core` (protocol + config/runtime only; no SDK, no fs, no
   clock/random of its own: take `now`/a clock and a random source as inputs).
3. Talks to one external system (Ollama, x402/Solana, Iroh, 8004 registry, an
   HTTP index)? -> an adapter `packages/<kind>-<name>`. It may use protocol,
   core, config, runtime and its SDK; never another adapter, `node` or apps.
4. Composes adapters into a running local node for either role (lifecycle,
   roles/keys, seller free channels, seller payment-session hosting, control
   startup)? -> `packages/node`. Buyer orchestration (selection, discovery,
   routing, payment-session manager activation, the buyer endpoint, buyer API
   keys)? -> `packages/buyer`.
   `packages/node` takes no new `buyer-*`, `seller-*` or `catalog-*` module
   (`pnpm node-kit:check`): new buyer code goes in `packages/buyer`, and an
   existing node module that needs it takes it through a port.
   `packages/node` takes no new `buyer-*`, `seller-*` or `catalog-*` module
   (`pnpm node-kit:check`): new buyer code goes in `packages/buyer`, and an
   existing node module that needs it takes it through a port.
5. A process the user starts or deploys? -> the owning `apps/<name>`. Choose it
   from the Apps table in `docs/architecture.md`. Apps never import each other;
   shared logic moves down to the package layer that owns it.
6. Operator-changeable value (port, limit, timeout, relay, index URL) or a local
   path? -> `packages/config` (`src/home*.ts` for paths). Fixed operational
   values stay in the owning package's `constants.ts`.
7. Shared Cloudflare Worker support used by the Worker apps (D1 client, rate
   limits, error envelope, strict JSON/UTF-8 steps, https/loopback request
   check)? -> `packages/worker` (imports no workspace package; only the Worker
   apps import it).
8. Platform helper with no product meaning (atomic JSON, private logs,
   processes, memory, loopback guard)? -> `packages/runtime` (config only).
9. Devnet funding, gate runs, exact scheme, lab facilitator, evidence? -> `lab/`
   (may import anything except `packages/worker`; nothing in product imports
   it).
10. Offline test -> `tests/*.test.ts` (product, public entries only),
    `tests/lab/` (lab code), helpers in `tests/support/` (no cases); tooling
    tests in `tooling/**/*.test.ts`.

Splitting by concern inside a package uses a filename prefix, as in
`packages/protocol/src/control-*.ts`, `packages/core/src/seller-selection-*.ts`,
`packages/transport-iroh/src/control-{client,server,io}.ts` and
`packages/buyer/src/selection-*.ts`.

## 2. Worked examples from the tree

| Code                                        | Lives in                                                                          | Why                                                        |
| ------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `selectSellers` filters + weighted sampling | `packages/core/src/seller-selection*.ts`                                          | pure policy; caller passes `now`, random, stats            |
| control request framing/validation          | `packages/protocol/src/control-*.ts`, `packages/protocol/vectors/control-v2.json` | wire contract                                              |
| `createControlQuote` / `acceptControlQuote` | `packages/core/src/control-quotes.ts`                                             | pure quote policy, no adapter                              |
| `ControlAdmission` leases                   | `packages/core/src/control-admission.ts`                                          | pure policy with an injected clock                         |
| Iroh control client/server                  | `packages/transport-iroh/src/control-*.ts`                                        | Iroh I/O only                                              |
| seller control startup/readiness            | `packages/node/src/control-*.ts`                                                  | composes transport + core                                  |
| seller engine plugin (refuse, create)       | `packages/node/src/engine-registry-<kind>.ts`                                     | implements `engine-factory`; register in `engine-registry` |
| seller daemon composition                   | `packages/node/src/seller.ts`                                                     | free execution and payment sessions for priced offers      |
| buyer selection, offer race                 | `packages/buyer/src/selection.ts`, `offer-race.ts`                                | buyer orchestration; `apps/node` only parses arguments     |
| discovery index client                      | `packages/discovery-http`                                                         | HTTP adapter; index defaults in `config`                   |
| discovery index server (Worker)             | `apps/discovery-index`                                                            | deployable app; verification via protocol only             |
| D1 client, rate limits, Worker error shape  | `packages/worker`                                                                 | shared by Worker apps only; imports no workspace package   |
| `GYBLOS_HOME` / `GYBLOS_LAB_HOME` layout    | `packages/config/src/home*.ts`                                                    | only path owners                                           |
| `config.toml` validator, precedence         | `packages/node/src/node-config*.ts`, `packages/node/schemas/`                     | node composes adapter URL policies                         |
| `gyblos` CLI (`config validate`)            | `apps/node/src/bin.ts` → `entry.ts` → `cli.ts`                                    | one entry; output never prints env values                  |
| devnet wallet config, `gate:*`              | `lab/harness`                                                                     | lab-only                                                   |

## 3. Add a package, adapter or app

1. Name it so `layerOf` in `tooling/boundaries/config.ts` maps it: adapters
   must match `payments-*|identity|engine-*|transport-*|discovery-*|telemetry-*`. Any
   other new package name fails with "Unmapped source package"; extending the
   map is a tooling change with a case in `tooling/boundaries/check.test.ts`.
   Every `apps/<name>` maps to the apps layer and gets its own independence
   rule automatically.
2. `package.json`: `"name": "@gyblos/<name>"`, `"private": true`,
   `"type": "module"`, explicit `exports` (`"./x": "./src/x.ts"`),
   `workspace:*` deps only on allowed layers, SDK versions pinned exactly (see
   `packages/discovery-http/package.json`).
3. Add `"@gyblos/<name>": "workspace:*"` to the root `package.json`, run
   `pnpm install` and commit the lockfile. `packages/*` and `apps/*` are already
   in `pnpm-workspace.yaml`; a new `lab/*` package is not.
4. Keep codes in `constants.ts` (`as const`), typed errors in
   `errors.ts`.
5. Tests in `tests/<name>*.test.ts` via public exports; fixtures in
   `tests/support/`. Write the failing case first.
6. Docs: one row in `docs/architecture.md`, a topical `docs/<name>.md` if it has
   a contract, and a README link. `AGENTS.md` describes adapters by the regex,
   so it changes only for a new adapter kind or layer.
7. Run the tier of the validation loop the change needs: the files that cover
   it while iterating, `pnpm typecheck` before pushing, and CI on the final head
   as the merge gate named in `AGENTS.md`. Report exact counts.

## 4. When a check fails

- `adapter-X-is-independent` / `app-X-is-independent`: move shared code down
  (core or node); do not re-export across.
- `package-boundaries` (eslint): a relative import left its package; import by
  `@gyblos/<name>/<export>` and add the export.
- `Unresolved import`: the target is not in the package's `exports`.
- `Unmapped source package`: see step 3.1.
- Never silence a rule, add a baseline or cast to pass.
