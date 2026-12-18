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
list stays served, and the catalog adds every other name. A configured route
takes the catalog's free or paid offers for its name, so key scoping still
applies. A buyer with a pinned seller and no `catalog_models` serves exactly its
configured list, as before. Nothing is rewritten in the configuration file, so a
stale subset heals on start without losing a route.

## Consequences

- Open buyers without `[[models]]` list the catalog instead of the single
  request model, and a request that names no model gets the 404 that lists the
  served names. There is no default model.
- `[[models]]` plus `catalog_models` now parses; the combination is no longer
  refused.
- Pinned buyers keep the previous behavior, so a fixed list stays available by
  pinning a seller.
