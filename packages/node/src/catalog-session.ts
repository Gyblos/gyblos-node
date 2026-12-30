// Owns lazy in-memory lookup, replacement cancellation and signed expiry; never touches custody.
import { setTimeout as delay } from 'node:timers/promises';

import type { BuyerTransport, SolanaNetwork } from '@gyblos/config/network';
import type { DiscoveryFetch } from '@gyblos/discovery-http';
import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';
import {
  createDiagnostics,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import { CATALOG_REFRESH_DIAGNOSTICS } from './catalog-constants';
import {
  CATALOG_STATE,
  CatalogProfiles,
  emptyCatalog,
  NETWORK_CATALOG,
  parseNetworkCatalog,
  validCatalogQuery,
  type NetworkCatalog,
} from './catalog-model';
import {
  browseAnnouncements,
  freshUntil,
  listedTwice,
  readAnnouncements,
  renewalReader,
  sellerFingerprint,
  type CatalogSellerChoice,
} from './catalog-reader';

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
interface CatalogSource {
  profiles: CatalogProfiles;
  network: SolanaNetwork;
  sink?: DiagnosticSink;
  transport?: BuyerTransport;
}
function readCatalog(
  fetch: DiscoveryFetch,
  model: string,
  now: () => number,
  signal: AbortSignal,
  offers: Map<string, CatalogSellerChoice>,
  listed: Set<string>,
  { network, sink, profiles, transport }: CatalogSource,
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
        { transport },
        limit,
        profiles,
      )
    : browseAnnouncements(fetch, now, signal, offers, network, listed, {
        profiles,
        transport,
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
  source: CatalogSource,
) {
  const { sink, profiles } = source;
  let snapshot = emptyCatalog();
  let choices = new Map<string, CatalogSellerChoice>();
  const sellers = listedTwice(now);
  const held = heldOffers(now);
  let closed = signal.aborted;
  let sequence = 0;
  let pending: PendingLookup | null = null;
  function summary() {
    snapshot = expireListings(snapshot, now());
    const models = snapshot.models.filter(profiles.allows);
    return parseNetworkCatalog(
      models.length === snapshot.models.length
        ? snapshot
        : {
            ...snapshot,
            models,
            state: models.length ? CATALOG_STATE.READY : CATALOG_STATE.EMPTY,
          },
    );
  }
  function close() {
    closed = true;
    pending?.controller.abort();
    snapshot = emptyCatalog(CATALOG_STATE.ERROR);
  }
  if (!closed) signal.addEventListener('abort', close, { once: true });
  let nextRefresh = 0;
  let kept = false;
  let opened = false;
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
          source,
          limit,
        );
        if (!closed && sequence === current) {
          kept = listed.size === 0 && keepsListings(model, loaded);
          refreshFailed(model === '' && loaded.state === CATALOG_STATE.ERROR);
          if (!kept) {
            if (model) held.clear();
            else held.replace(choices, listed);
            choices = offers;
            if (loaded.state !== CATALOG_STATE.ERROR)
              sellers.read(listed, loaded.truncated);
            if (!model && !opened) {
              opened = true;
              nextRefresh = now() + NETWORK_CATALOG.OPENING_READ_MS;
            }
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
    return load('');
  }
  async function look(model: string) {
    const found = await load(model);
    const asked = sequence;
    if (found.query !== model || found.state !== CATALOG_STATE.EMPTY)
      return found;
    await delay(NETWORK_CATALOG.SECOND_LOOK_MS, undefined, { signal }).catch(
      () => undefined,
    );
    if (closed || (sequence !== asked && pending?.query !== model))
      return found;
    const again = await load(model, NETWORK_CATALOG.SECOND_LOOK_LIMIT);
    return again.query === model && again.state !== CATALOG_STATE.ERROR
      ? again
      : found;
  }
  return {
    summary,
    browse,
    async sellers() {
      const catalog = await browse();
      if (
        kept ||
        sellers.rounds() < 2 ||
        catalog.query !== '' ||
        catalog.truncated ||
        (catalog.state !== CATALOG_STATE.READY &&
          catalog.state !== CATALOG_STATE.EMPTY)
      )
        return null;
      return sellers.sellers();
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

function current(
  profiles: CatalogProfiles,
  offerId: string,
  choice?: CatalogSellerChoice,
) {
  return choice &&
    profiles.allows({
      offerId,
      sellerFingerprint: sellerFingerprint(choice.nodeId),
    })
    ? choice
    : undefined;
}

function remember(held: Map<string, string>, catalog: NetworkCatalog) {
  if (catalog.state === CATALOG_STATE.ERROR) return catalog;
  held.clear();
  for (const model of catalog.models)
    if (model.offerId) held.set(model.offerId, catalog.query);
  return catalog;
}

export function createCatalogSession(
  fetch: DiscoveryFetch,
  now: () => number,
  signal: AbortSignal,
  sink: DiagnosticSink | undefined,
  network: SolanaNetwork,
  transport?: BuyerTransport,
) {
  const profiles = new CatalogProfiles();
  const source = { network, profiles, sink, transport };
  const view = () => createCatalogView(fetch, now, signal, source);
  const browse = view();
  const manual = view();
  let auto: ReturnType<typeof createCatalogView> | undefined;
  const listed = {
    browse: new Map<string, string>(),
    manual: new Map<string, string>(),
    auto: new Map<string, string>(),
  };
  const renew = renewalReader(
    (query, offers) =>
      readCatalog(fetch, query, now, signal, offers, new Set(), source),
    now,
  );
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
    profiles,
    browse: () => browse.browse().then(browsed),
    lookup(model: string, automatic = false) {
      if (!automatic)
        return manual
          .lookup(model)
          .then((found) =>
            found.query === model ? remember(listed.manual, found) : found,
          );
      auto ??= view();
      return auto
        .lookup(model)
        .then((found) =>
          found.query === model ? remember(listed.auto, found) : found,
        );
    },
    resolve: (id: string) =>
      current(
        profiles,
        id,
        browse.resolve(id) ?? manual.resolve(id) ?? auto?.resolve(id),
      ),
    async refresh(id: string) {
      const query =
        listed.manual.get(id) ?? listed.auto.get(id) ?? listed.browse.get(id);
      return query === undefined
        ? undefined
        : current(profiles, id, await renew(query, id));
    },
  };
}

export function createOfferResolver(
  catalog: ReturnType<typeof createCatalogSession>,
  search: ReturnType<typeof createCatalogSession>,
) {
  catalog.profiles.share(search.profiles);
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
