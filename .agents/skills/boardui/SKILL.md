---
name: boardui
description: Explorer BoardUI and shadcn registry workflow for gyblos-node. Use when changing apps/explorer UI, evaluating upstream BoardUI components in design/boardui, adopting upstream source into apps/explorer, or changing components/board or registry.json.
---

# BoardUI in the Explorer

This is the gyblos-node-specific BoardUI procedure. `AGENTS.md` owns the
repository rules, and `apps/explorer/DESIGN.md` owns the shipped Explorer
design. Upstream BoardUI documentation and examples are background only; when
they disagree with those files, the repository sources win.

## Sources of truth

- `apps/explorer/DESIGN.md`: the operative design contract for the Explorer
  and for published `components/board` items.
- `design/boardui/README.md`: the upstream catalog workspace, design-review
  evidence, and evaluated component decisions. Its all-components `sync` and
  live-registry commands are superseded for agent use by the filtered mirror
  procedure below.
- `apps/explorer/boardui.json`: the path and import-alias configuration the
  BoardUI CLI reads when it writes upstream source into the Explorer package.
- `apps/explorer/boardui/`: upstream BoardUI source already installed and
  adapted for the Explorer. `SOURCES.txt` records provenance and adaptations;
  keep its license attribution intact.
- `apps/explorer/components/board/`: reusable Gyblos board components.
- `apps/explorer/registry.json`: the source definition for the public shadcn
  registry. `apps/explorer/scripts/build-registry.ts` builds it into ignored
  `public/r` output.

## Before changing Explorer UI

1. Read `apps/explorer/DESIGN.md` and the relevant sections of
   `design/boardui/README.md` before editing.
2. Reuse an existing component from `components/board` when one fits. If none
   fits, use an installed upstream primitive from `boardui/components` through
   the existing Explorer wrappers or add a small reusable wrapper in
   `components/board`. When upstream BoardUI already ships the missing piece,
   adopt it through the workflow below instead of rebuilding it. Hand-build
   only what no existing, installed or upstream component provides.
3. Follow the Explorer contract for tokens, typography, surfaces, controls,
   motion, loading, charts, responsive behavior and review coverage. Upstream
   marketing defaults do not apply to the shipped Explorer.
4. Keep the public registry in mind from the start. When the change touches a
   reusable component, its registry dependencies, npm dependency pins, theme
   tokens, font mappings, license files and published file closure are part of
   the same change.

## Evaluating upstream BoardUI

Use the catalog workspace, not the Explorer app, to survey upstream components.
Do not use the catalog's `sync` or any all-components mode: the live registry is
mutable and includes non-component material such as provider-specific agent
rules and example endpoints. Until the catalog README is updated, its
all-components `sync` and live-registry instructions are superseded for agent
use by the filtered mirror procedure here.

Before any CLI write, inspect the current free item JSON and every transitive
`registryDependencies` item for the exact names being installed. Confirm the
current license tier and retrieval date. Hash each item as SHA-256 over the
raw bytes of its `<name>.json`; record those hashes, or a closure digest made
by hashing the sorted newline-separated `<name>:<sha256>` lines, in the
provenance note. Reject absolute or traversing file or asset targets,
provider-specific rule files, agent instructions, unexpected application
routes and unexpected file types. Treat `.agents/skills/boardui/references/components.md` as a historical snapshot, not proof of the current
free or Pro tier. The temporary mirror must serve only the validated index,
item JSON and reviewed assets. Reject or separately mirror and validate any
item with assets; never let the CLI fetch assets from the live host. If the
closure needs a missing npm dependency, make the exact-pin dependency change
first and run `pnpm install --frozen-lockfile` so the CLI has nothing to
install.

After that preflight, copy the exact validated item JSON files byte-for-byte
into a temporary mirror as `<name>.json`, with asset URL paths preserved when
reviewed assets are needed. Write the mirror `registry.json` with the upstream
index shape but an `items` array containing only that validated closure. Serve
that mirror only on loopback, for example with
`python3 -m http.server 48731 --bind 127.0.0.1 --directory <mirror-dir>`,
and install only the exact review set used by the catalog preview. Never point
the CLI at the live registry directly:

```sh
pnpm install --frozen-lockfile
cd design/boardui
boardui_config=$(mktemp -d)
mirror_port=48731
env -u BOARDUI_LICENSE_KEY -u BOARDUI_LICENSE_INSTANCE \
  -u BOARDUI_LICENSE_API -u BOARDUI_PRO_REGISTRY_URL \
  -u BOARDUI_TELEMETRY_URL \
  BOARDUI_REGISTRY_URL="http://127.0.0.1:$mirror_port" \
  BOARDUI_ASSETS_URL="http://127.0.0.1:$mirror_port" \
  BOARDUI_TELEMETRY_DISABLED=1 XDG_CONFIG_HOME="$boardui_config" \
  ./node_modules/.bin/boardui add orders-chart-card stat-cards chip pagination \
  segmented-control select table tabs --yes
cd ../..
pnpm --filter @gyblos/boardui-catalog typecheck
pnpm --filter @gyblos/boardui-catalog preview
```

The workspace uses the BoardUI CLI and npm dependency closure locked by the
repository lockfile, but the upstream registry itself is live input. `--yes`
keeps files already present in the catalog, so a repeated targeted
install does not refresh existing source. For an update comparison, use the
live per-item registry JSON or a deliberate catalog refresh after review. The
generated catalog source, preview assets and example endpoint are local
design-review material, not Explorer source. The preview listens on port 4194
and uses demonstration data.

## Adopting or updating an upstream component

1. Choose the exact upstream registry name from the catalog or the upstream
   component list. Do not purchase, activate or use BoardUI Pro material unless
   the maintainer explicitly authorizes it; even then, stop and use a
   separately approved authenticated-mirror procedure rather than this one.
2. Preflight the live registry closure before writing anything: inspect the
   current item JSON and every transitive `registryDependencies` item; confirm
   the current license tier and retrieval date. Hash each item as SHA-256 over the
   raw bytes of its `<name>.json`; record those hashes, or a closure digest
   made by hashing the sorted newline-separated `<name>:<sha256>` lines, in the
   provenance note. Reject absolute or traversing file or asset targets,
   provider-specific rule files, agent instructions, unexpected application
   routes and unexpected file types. The temporary mirror must serve only the validated index, item JSON and reviewed
   assets. Reject or separately mirror and validate any item with assets; never
   let the CLI fetch assets from the live host. If a needed npm dependency is
   missing, make the exact-pin dependency change first and run
   `pnpm install --frozen-lockfile` so the CLI has nothing to install.
3. Use the lockfile-installed CLI with `apps/explorer` as its working
   directory, with telemetry off, without ambient license state and with the
   registry pointed at the validated loopback mirror. In a POSIX shell after
   the preflight:

   ```sh
   cd apps/explorer
   boardui_config=$(mktemp -d)
   mirror_port=48731
   env -u BOARDUI_LICENSE_KEY -u BOARDUI_LICENSE_INSTANCE \
     -u BOARDUI_LICENSE_API -u BOARDUI_PRO_REGISTRY_URL \
     -u BOARDUI_TELEMETRY_URL \
     BOARDUI_REGISTRY_URL="http://127.0.0.1:$mirror_port" \
     BOARDUI_ASSETS_URL="http://127.0.0.1:$mirror_port" \
     BOARDUI_TELEMETRY_DISABLED=1 XDG_CONFIG_HOME="$boardui_config" \
     ../../design/boardui/node_modules/.bin/boardui add <exact-name> --yes
   ```

   That binary is the exact `boardui` dependency declared by
   `@gyblos/boardui-catalog`; do not substitute a floating download. If it is
   missing, install the workspace dependencies instead of downloading another
   CLI version. Name each component explicitly and keep `--yes`: the
   interactive picker and prompts do not work in a non-interactive agent
   shell. Do not use the catalog's all-components mode in the Explorer or the
   catalog. A CLI-generated `package.json` or lockfile diff means the preflight
   failed; revert it and restart the review. Never use ambient user state for
   license material.

4. Never run the upstream project setup in this repository. The Explorer is
   already configured, and generic setup or rule-installation commands must
   not write provider-specific rule files, replace the root agent
   instructions, overwrite the Explorer token files or create a second design
   source.
5. Review every written file before adapting it. Registry dependencies resolve
   transitively, so inspect the whole closure rather than only the named
   component. Upstream dependency specifications can be ranges; keep Explorer
   package and registry metadata at the exact versions required by the
   registry before handoff.
6. For a component that is already vendored, `--yes` keeps the existing file.
   Compare the current upstream source in the catalog or registry JSON with
   the vendored adaptation first. Use `--overwrite` only for a deliberate
   update, then reapply the Gyblos adaptations in the same change.
7. Adapt upstream source to the Explorer contract instead of copying it
   verbatim: semantic Gyblos tokens, compact typography and surfaces,
   reduced-motion behavior, class lists merged with the existing `cx` helper
   rather than string concatenation or plain `clsx`, relative imports used by
   the surrounding vendored source, and any API narrowing needed by the
   wrapper. Update `apps/explorer/boardui/SOURCES.txt` with the component,
   provenance, retrieval date, content hash and adaptations.
8. The CLI may write imports with the `@boardui` prefix, which
   `tsconfig.json` maps inside the Explorer package. Follow the surrounding
   vendored source and use relative imports instead; they are mandatory for
   files published through the Gyblos registry because consumers install
   individual files without the Explorer compiler configuration.

## Changing the public registry

`components/board` is the canonical home of reusable Gyblos components, and
`registry.json` is the canonical registry definition. `public/r` is generated
and must not be committed.

When adding or changing a published item:

1. List every file an outside consumer needs, with each `target` equal to its
   repository `path` so relative imports keep working after installation.
2. Keep internal `registryDependencies` complete; the builder rewrites them to
   public item URLs.
3. Pin npm dependency versions in the item metadata and keep the dependency
   closure consistent with `apps/explorer/package.json`.
4. Preserve the `gyblos-theme` and `board-base` token and font mappings,
   including fallbacks that work outside the Explorer app.
5. Keep license and attribution files in the items that need them.
6. Build the registry before handoff:

   ```sh
   pnpm --filter @gyblos/explorer registry:build
   ```

A consuming Gyblos app installs published items with the pinned shadcn CLI
configured in that app and the public item URL
(`https://explorer.gyblos.com/r/<name>.json`). Do not copy published component
source by hand, and do not install the Explorer's own public registry back
into the Explorer.

## Validation checklist

For Explorer UI or registry work, run the focused validation that matches the
change. Focused validation includes:

```sh
pnpm --filter @gyblos/explorer registry:build
pnpm --filter @gyblos/explorer build
pnpm typecheck
```

Before handoff, run the repository validation checks required by the PR
workflow. Visual changes also need the light/dark, desktop/mobile, loading,
empty, unavailable, reduced-motion and keyboard review required by
`apps/explorer/DESIGN.md`. Record what was not verified.

## Upstream reference material

The files in `.agents/skills/boardui/references/` are upstream BoardUI reference snapshots:
`components.md` is the exact-name component catalog with license tiers; the
other files cover theming, page patterns and motion recipes. They are
background reading, not gyblos-node procedure. Their setup commands, project layout, import
examples, agent-rule installation and styling defaults do not apply to this
repository. Read them to understand upstream intent, then implement through the
workflow and sources of truth above.

## Editing this skill

The canonical skill lives at `.agents/skills/boardui/SKILL.md`. Never edit the
`.claude/skills/boardui` mirror directly. In a checkout that keeps symlinks,
the mirror follows the canonical file automatically; in a checkout with
materialized copies, refresh the mirror only through
`pnpm skills:materialize:replace` after reviewing the drift. Always run
`pnpm skills:check` after changing this skill.
