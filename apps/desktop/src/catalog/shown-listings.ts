import {
  CATALOG_STATE,
  NETWORK_CATALOG,
  type AnnouncedModel,
  type NetworkCatalog,
} from '@gyblos/node/catalog-model';

const SHOWN_MS = 2 * (NETWORK_CATALOG.REFRESH_MS + NETWORK_CATALOG.REQUEST_MS);

interface Shown {
  model: AnnouncedModel;
  until: number;
}

const terms = (model: AnnouncedModel) =>
  JSON.stringify([
    model.modelId,
    model.variant,
    model.quantization,
    model.contextTokens,
  ]);
const keyOf = (model: AnnouncedModel) =>
  model.offerId ?? JSON.stringify([terms(model), model.free]);

function replaces(next: AnnouncedModel, isNew: boolean, old: AnnouncedModel) {
  return (
    (next.sellerFingerprint !== undefined &&
      next.sellerFingerprint === old.sellerFingerprint &&
      next.modelId === old.modelId) ||
    (isNew && next.free !== old.free && terms(next) === terms(old))
  );
}

export function shownListings(
  now: () => number,
  allows: (model: AnnouncedModel) => boolean = () => true,
) {
  const seen = new Map<string, Shown>();
  let readAt = 0;
  return (catalog: NetworkCatalog): NetworkCatalog => {
    if (
      catalog.state === CATALOG_STATE.LOADING ||
      catalog.state === CATALOG_STATE.IDLE
    )
      return catalog;
    const { query, checkedAt, models } = catalog;
    const current = now();
    const listed = new Map(models.map((model) => [keyOf(model), model]));
    const added = models.map((model) => ({
      model,
      isNew: !seen.has(keyOf(model)),
    }));
    const kept = [...seen].filter(
      ([key, { model, until }]) =>
        listed.has(key) ||
        (until > current &&
          until - current <= SHOWN_MS &&
          !added.some(({ model: next, isNew }) =>
            replaces(next, isNew, model),
          )),
    );
    const rows = new Map(kept.filter(([, row]) => allows(row.model)));
    if (checkedAt !== null) {
      readAt = Math.max(readAt, checkedAt);
      for (const [key, model] of listed)
        rows.set(key, { model, until: checkedAt + SHOWN_MS });
    }
    if (!query) {
      seen.clear();
      for (const [key, row] of rows) seen.set(key, row);
    }
    let room = NETWORK_CATALOG.MAX_MODELS - listed.size;
    const shown = [...rows]
      .filter(([, { model }]) => !query || model.modelId === query)
      .filter(([key]) => listed.has(key) || room-- > 0)
      .slice(0, NETWORK_CATALOG.MAX_MODELS)
      .map(([key, { model, until }]) => ({
        ...model,
        expiresAt: listed.has(key) ? Math.max(model.expiresAt, until) : until,
      }));
    return shown.length
      ? {
          ...catalog,
          state: CATALOG_STATE.READY,
          checkedAt: checkedAt ?? readAt,
          models: shown,
        }
      : catalog;
  };
}
