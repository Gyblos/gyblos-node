# ADR 0017: Serve the network catalog to open buyers alongside configured models

- Status: Accepted
- Date: 2026-12-17
- Owners: Gyblos maintainers

## Context

A buyer's `/v1/models` served only its configured `[[models]]` list when one was
present, and otherwise the single request model. The network catalog (#1151) was
served only when `catalog_models = true`, which was refused together with
`[[models]]`. A coding tool therefore saw the configured subset while Chat
showed every catalog model the key could use.

## Decision

With open discovery and no pinned seller (no `pinned_node_id` and no
`[[sellers]]`), the buyer serves the catalog routes the key can see, without any
flag. `catalog_models = true` serves the same catalog with any discovery. A
configured `[[models]]` route keeps its own selection, aliases and `max_tokens`:
a configured name wins over a catalog name, a configured name the index does not
list stays served, and the catalog adds every other name. Configured names come
first in file order; catalog names follow by name. A configured route takes the
catalog's free or paid offers for its name, or for the variant its bare id
names, so key scoping still applies. A buyer with a pinned seller
(`pinned_node_id` or `[[sellers]]`) and no `catalog_models` serves exactly its
configured list, as before. Nothing is rewritten in the configuration file, so a
stale subset heals on start without losing a route.

## Consequences

- Catalog-served buyers list the catalog. Without `[[models]]` it replaces the
  single request model; with `[[models]]` it is added to the configured names. A
  request that names no model is refused with a 404 that lists the served names;
  it is not sent to the first one. There is no default model.
- The first visible configured name is the first listed model, so Claude Code
  setup keeps it as its default. With no configured names, the first served name
  by name is that default.
- A bare model id such as `qwen3-0.6b` is an alias of the variant that carries
  it, when the index announces no other name with that id, served or not. A
  model whose read failed keeps the names it last announced. The desktop sends
  its bare default id and existing tool configs keep working. Otherwise the bare
  id is a 404 that lists the served names. A spelled name such as `vendor/m`
  answers as `m` when that route is visible to the caller.
- Limit, decided for review: a paid or otherwise unserved variant with the same
  id also blocks the alias for every caller, so a bare id can 404 while such a
  variant is announced. Tying the alias to the caller's visible names would
  avoid this, but would make the alias depend on the key.
- `[[models]]` plus `catalog_models` now parses; the combination is no longer
  refused.
- A free-only key still sees a configured name the index does not list. Every
  route for that key is capped to free offers, so a paid session is refused and
  only a free seller can answer. Hiding such names from free keys is an open
  question for the maintainers.
- Paid-only configured names follow the same `paid_auto` and key-limit scoping
  as catalog names.
- If the index cannot be read and no list was read yet, configured names are
  refused too (503 `FREE_BUYER_NO_OFFER`) until a read succeeds. With a held
  list, the buyer keeps serving it. The first chat after the 30-second list
  lifetime waits for one catalog read, the same latency `catalog_models` buyers
  already had.
- Desktop Auto routes only the `[[models]]` names, or the request model when
  none are configured. Moving it to the catalog is a follow-up.
- Pinned buyers keep the previous behavior, so a fixed list stays available by
  pinning a seller.
