// Owns lazy in-memory lookup, replacement cancellation and signed expiry; never touches custody.
import { setTimeout as delay } from 'node:timers/promises';

import type { SolanaNetwork } from '@gyblos/config/network';
import type { DiscoveryFetch } from '@gyblos/discovery-http';
import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';
import {
  createDiagnostics,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import { CATALOG_REFRESH_DIAGNOSTICS } from './catalog-constants';
import {
  CATALOG_STATE,
  emptyCatalog,
  NETWORK_CATALOG,
  parseNetworkCatalog,
  validCatalogQuery,
  type NetworkCatalog,
} from './catalog-model';
import {
  browseAnnouncements,
  readAnnouncements,
  type CatalogSellerChoice,
} from './catalog-reader';
import { freshUntil, listedTwice, renewalReader } from './catalog-renewal';

interface PendingLookup {
  query: string;
  controller: AbortController;
  result: Promise<NetworkCatalog>;
}
function expireListings(
  snapshot: NetworkCatalog,
  current: number,
): NetworkCatalog {
  if (
    snapshot.checkedAt !== null &&
    (current < snapshot.checkedAt ||
      snapshot.models.some((model) => model.expiresAt <= current))
  ) {
    const models =
      current < snapshot.checkedAt
        ? []
        : snapshot.models.filter((model) => model.expiresAt > current);
    return {
      ...snapshot,
      models,
      state: models.length ? CATALOG_STATE.READY : CATALOG_STATE.STALE,
    };
  }
  return snapshot;
}
function readCatalog(
  fetch: DiscoveryFetch,
  model: string,
  now: () => number,
  signal: AbortSignal,
  offers: Map<string, CatalogSellerChoice>,
  listed: Set<string>,
  network: SolanaNetwork,
  sink?: DiagnosticSink,
  limit?: number,
) {
  return model
    ? readAnnouncements(
        fetch,
        model,
        now,
        signal,
        network,
        offers,
        true,
        sink,
        listed,
        undefined,
        limit,
      )
    : browseAnnouncements(fetch, now, signal, offers, network, listed, {
        limit,
      });
}
function heldOffers(now: () => number) {
  let offers = new Map<string, CatalogSellerChoice>();
  const live = (choice: CatalogSellerChoice) => choice.expiresAt > now();
  return {
    replace(
      previous: ReadonlyMap<string, CatalogSellerChoice>,
      listed: ReadonlySet<string>,
    ) {
      offers = new Map(
        [...offers, ...previous].filter(
          ([, choice]) => live(choice) && !listed.has(choice.nodeId),
        ),
      );
    },
    clear: () => offers.clear(),
    get(offerId: string) {
      const choice = offers.get(offerId);
      return choice && live(choice) ? choice : undefined;
    },
  };
}

function createCatalogView(
  fetch: DiscoveryFetch,
  now: () => number,
  signal: AbortSignal,
  network: SolanaNetwork,
  sink?: DiagnosticSink,
) {
  let snapshot = emptyCatalog();
  let choices = new Map<string, CatalogSellerChoice>();
  const sellers = listedTwice();
  const held = heldOffers(now);
  let closed = signal.aborted;
  let sequence = 0;
  let pending: PendingLookup | null = null;
  function summary() {
    snapshot = expireListings(snapshot, now());
    return parseNetworkCatalog(snapshot);
  }
  function close() {
    closed = true;
    pending?.controller.abort();
    snapshot = emptyCatalog(CATALOG_STATE.ERROR);
  }
  if (!closed) signal.addEventListener('abort', close, { once: true });
  let nextRefresh = 0;
  let kept = false;
  const diagnostics = createDiagnostics({
    component: CATALOG_REFRESH_DIAGNOSTICS.component,
    operation: CATALOG_REFRESH_DIAGNOSTICS.operation,
    phases: [CATALOG_REFRESH_DIAGNOSTICS.phase],
    codes: [CATALOG_REFRESH_DIAGNOSTICS.code],
    sink,
  });
  function keepsListings(model: string, next: NetworkCatalog | null) {
    return (
      model === '' &&
      (next === null || next.state !== CATALOG_STATE.READY) &&
      expireListings(snapshot, now()).models.length > 0
    );
  }
  function refreshFailed(failed: boolean) {
    if (!failed) return;
    nextRefresh = now() + NETWORK_CATALOG.RETRY_MS;
    diagnostics.start().report({
      phase: CATALOG_REFRESH_DIAGNOSTICS.phase,
      code: CATALOG_REFRESH_DIAGNOSTICS.code,
      level: DIAGNOSTIC_LEVELS.WARN,
    });
  }
  async function load(model: string, limit?: number) {
    if (closed) return emptyCatalog(CATALOG_STATE.ERROR);
    if (pending?.query === model) return pending.result;
    pending?.controller.abort();
    const current = ++sequence;
    const controller = new AbortController();
    if (model) snapshot = emptyCatalog(CATALOG_STATE.LOADING, model);
    const result = (async () => {
      try {
        const offers = new Map<string, CatalogSellerChoice>();
        const listed = new Set<string>();
        const loaded = await readCatalog(
          fetch,
          model,
          now,
          controller.signal,
          offers,
          listed,
          network,
          sink,
          limit,
        );
        if (!closed && sequence === current) {
          kept = keepsListings(model, loaded);
          refreshFailed(model === '' && loaded.state === CATALOG_STATE.ERROR);
          if (!kept) {
            if (model) held.clear();
            else held.replace(choices, listed);
            choices = offers;
            if (loaded.state !== CATALOG_STATE.ERROR)
              sellers.read(listed, loaded.truncated);
            if (!model && !loaded.truncated && sellers.complete() === 1)
              nextRefresh = now() + NETWORK_CATALOG.SECOND_READ_MS;
            snapshot = loaded;
          }
        }
      } catch {
        if (!closed && sequence === current) {
          kept = keepsListings(model, null);
          refreshFailed(model === '');
          if (!kept) snapshot = emptyCatalog(CATALOG_STATE.ERROR, model);
        }
      } finally {
        if (pending?.controller === controller) pending = null;
      }
      return summary();
    })();
    pending = { query: model, controller, result };
    return result;
  }
  function browse() {
    const current = now();
    if (pending?.query === '') return pending.result;
    if (freshUntil(current, nextRefresh)) return Promise.resolve(summary());
    nextRefresh = current + NETWORK_CATALOG.REFRESH_MS;
    return load(
      '',
      sellers.complete() === 1 ? NETWORK_CATALOG.SECOND_READ_LIMIT : undefined,
    );
  }
  const pause = (ms: number) =>
    delay(Math.max(0, ms), undefined, { signal }).catch(() => undefined);
  async function look(model: string) {
    const found = await load(model);
    const asked = sequence;
    if (found.query !== model || found.state !== CATALOG_STATE.EMPTY)
      return found;
    await pause(NETWORK_CATALOG.SECOND_READ_MS);
    if (closed || (sequence !== asked && pending?.query !== model))
      return found;
    const again = await load(model, NETWORK_CATALOG.SECOND_READ_LIMIT);
    return again.query === model && again.state !== CATALOG_STATE.ERROR
      ? again
      : found;
  }
  return {
    summary,
    browse,
    async sellers() {
      let catalog = await browse();
      if (sellers.complete() === 1 && !catalog.truncated) {
        await pause(nextRefresh - now());
        catalog = await browse();
      }
      if (
        kept ||
        sellers.complete() < 2 ||
        catalog.query !== '' ||
        catalog.truncated ||
        (catalog.state !== CATALOG_STATE.READY &&
          catalog.state !== CATALOG_STATE.EMPTY)
      )
        return null;
      return sellers.either();
    },
    resolve(offerId: string) {
      if (closed) return undefined;
      const shown = summary().models.some((model) => model.offerId === offerId);
      const choice = shown ? choices.get(offerId) : held.get(offerId);
      return choice ? { ...choice } : undefined;
    },
    lookup(model: string) {
      return validCatalogQuery(model)
        ? look(model)
        : Promise.resolve(emptyCatalog(CATALOG_STATE.ERROR));
    },
  };
}

export function createCatalogSession(
  fetch: DiscoveryFetch,
  now: () => number,
  signal: AbortSignal,
  sink: DiagnosticSink | undefined,
  network: SolanaNetwork,
) {
  const browse = createCatalogView(fetch, now, signal, network, sink);
  const manual = createCatalogView(fetch, now, signal, network, sink);
  let auto: ReturnType<typeof createCatalogView> | undefined;
  const listed = {
    browse: new Map<string, string>(),
    manual: new Map<string, string>(),
    auto: new Map<string, string>(),
  };
  const renew = renewalReader(
    (query, offers) =>
      readCatalog(fetch, query, now, signal, offers, new Set(), network, sink),
    now,
  );
  const remember = (held: Map<string, string>, catalog: NetworkCatalog) => {
    if (catalog.state === CATALOG_STATE.ERROR) return catalog;
    held.clear();
    for (const model of catalog.models)
      if (model.offerId) held.set(model.offerId, catalog.query);
    return catalog;
  };
  const browsed = (catalog: NetworkCatalog) => {
    for (const { offerId, modelId } of catalog.models) {
      if (!offerId) continue;
      listed.browse.delete(offerId);
      listed.browse.set(offerId, modelId);
    }
    for (const id of [...listed.browse.keys()].slice(
      0,
      -NETWORK_CATALOG.MAX_KNOWN_OFFERS,
    ))
      listed.browse.delete(id);
    return catalog;
  };
  return {
    ...browse,
    browse: () => browse.browse().then(browsed),
    lookup(model: string, automatic = false) {
      if (!automatic)
        return manual
          .lookup(model)
          .then((found) =>
            found.query === model ? remember(listed.manual, found) : found,
          );
      auto ??= createCatalogView(fetch, now, signal, network, sink);
      return auto
        .lookup(model)
        .then((found) =>
          found.query === model ? remember(listed.auto, found) : found,
        );
    },
    resolve: (id: string) =>
      browse.resolve(id) ?? manual.resolve(id) ?? auto?.resolve(id),
    async refresh(id: string) {
      const query =
        listed.manual.get(id) ?? listed.auto.get(id) ?? listed.browse.get(id);
      return query === undefined ? undefined : renew(query, id);
    },
  };
}

export function createOfferResolver(
  catalog: ReturnType<typeof createCatalogSession>,
  search: ReturnType<typeof createCatalogSession>,
) {
  const resolve = (offerId: string) =>
    catalog.resolve(offerId) ?? search.resolve(offerId);
  return async (offerId: string) => {
    const found =
      resolve(offerId) ??
      (await search.refresh(offerId)) ??
      (await catalog.refresh(offerId));
    if (found) return found;
    await catalog.browse();
    return resolve(offerId);
  };
}
