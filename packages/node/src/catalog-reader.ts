// Projects verified listings. Paid offers retain a main-process binding to one seller and price pair.
import { createHash } from 'node:crypto';

import { DISCOVERY_INDEX_URLS } from '@gyblos/config/discovery';
import {
  discoveryFeed,
  usdcNetwork,
  type BuyerTransport,
  type SolanaNetwork,
} from '@gyblos/config/network';
import {
  fetchModels,
  fetchSellers,
  supersedes,
  type DiscoveredSeller,
  type DiscoveryFetch,
} from '@gyblos/discovery-http';
import type { BuyerSellerChoice as CatalogSellerChoice } from '@gyblos/protocol/buyer-api';
import { supportsBaseProfile } from '@gyblos/protocol/public-v2';
import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';
import {
  createDiagnostics,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import {
  CATALOG_DIAGNOSTICS,
  CATALOG_STATE,
  NETWORK_CATALOG,
} from './catalog-constants';
import {
  emptyCatalog,
  type AnnouncedModel,
  type CatalogProfiles,
  type NetworkCatalog,
} from './catalog-model';

type Catalog = DiscoveredSeller['catalog'];
type Model = Catalog['models'][number];
type Pricing = Model['pricing'];

const isFree = (pricing: Pricing) =>
  pricing.inputAtomicPerMtok === '0' && pricing.outputAtomicPerMtok === '0';

// A paid listing is shown only when its price is in an asset this app can show and pay.
const isPayable = (pricing: Pricing, network: SolanaNetwork) =>
  !isFree(pricing) &&
  usdcNetwork({ network: pricing.network, mint: pricing.asset }) === network;

const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');
export const sellerFingerprint = digest;

function announcementKey({ nodeId, owner }: Catalog, model: Model) {
  const { modelId, variant, quantization, contextTokens, pricing } = model;
  const { inputAtomicPerMtok, outputAtomicPerMtok } = pricing;
  const terms = isFree(pricing)
    ? null
    : [nodeId, owner, inputAtomicPerMtok, outputAtomicPerMtok];
  return JSON.stringify([modelId, variant, quantization, contextTokens, terms]);
}

function observeCatalog(
  profiles: CatalogProfiles,
  catalog: Catalog,
  network: SolanaNetwork,
) {
  profiles.observe(sellerFingerprint(catalog.nodeId), catalog.sequence, () =>
    catalog.models
      .filter(
        (model) =>
          supportsBaseProfile(model) && isPayable(model.pricing, network),
      )
      .map((model) => digest(announcementKey(catalog, model))),
  );
}
export { CATALOG_DIAGNOSTICS } from './catalog-constants';
export type { BuyerSellerChoice as CatalogSellerChoice } from '@gyblos/protocol/buyer-api';

function project(
  sellers: DiscoveredSeller[],
  modelId: string,
  checkedAt: number,
  network: SolanaNetwork,
  choices?: Map<string, CatalogSellerChoice>,
  listed?: Set<string>,
) {
  const models = new Map<string, AnnouncedModel>();
  let truncated = false;
  for (const seller of sellers) {
    const expiresAt = Math.min(
      seller.catalog.expiresAt,
      seller.presence.expiresAt,
    );
    if (expiresAt <= checkedAt) continue;
    const seen = new Set<string>();
    for (const model of seller.catalog.models) {
      if (model.modelId !== modelId) continue;
      const free = isFree(model.pricing);
      if (!free && !isPayable(model.pricing, network)) continue;
      listed?.add(seller.catalog.nodeId);
      if (!supportsBaseProfile(model)) continue;
      const key = announcementKey(seller.catalog, model);
      const { inputAtomicPerMtok, outputAtomicPerMtok } = model.pricing;
      if (seen.has(key)) continue;
      seen.add(key);
      const held = models.get(key);
      if (held) {
        held.announcements += 1;
        held.expiresAt = Math.min(held.expiresAt, expiresAt);
      } else if (models.size < NETWORK_CATALOG.MAX_MODELS) {
        const offerId = free ? undefined : digest(key);
        const { variant, quantization, contextTokens } = model;
        const terms = {
          modelId,
          variant,
          quantization,
          contextTokens,
          inputAtomicPerMtok,
          outputAtomicPerMtok,
          expiresAt,
        };
        if (offerId)
          choices?.set(offerId, {
            nodeId: seller.catalog.nodeId,
            owner: seller.catalog.owner,
            ...terms,
          });
        models.set(key, {
          ...(offerId && {
            offerId,
            sellerFingerprint: sellerFingerprint(seller.catalog.nodeId),
          }),
          ...terms,
          announcements: 1,
          free,
        });
      } else truncated = true;
    }
  }
  return { models: [...models.values()], truncated };
}
export async function readAnnouncements(
  fetch: DiscoveryFetch,
  model: string,
  now: () => number,
  signal: AbortSignal,
  network: SolanaNetwork,
  choices?: Map<string, CatalogSellerChoice>,
  followPages = false,
  sink?: DiagnosticSink,
  listed?: Set<string>,
  options: Pick<CatalogBrowseOptions, 'baseUrl' | 'transport'> = {},
  limit: number = NETWORK_CATALOG.MAX_ANNOUNCEMENTS,
  profiles?: CatalogProfiles,
): Promise<NetworkCatalog> {
  const operation = createDiagnostics({
    component: CATALOG_DIAGNOSTICS.component,
    operation: CATALOG_DIAGNOSTICS.operation,
    phases: [CATALOG_DIAGNOSTICS.phase],
    codes: [CATALOG_DIAGNOSTICS.code],
    sink,
  }).start();
  const deadline = AbortSignal.any([
    signal,
    AbortSignal.timeout(NETWORK_CATALOG.REQUEST_MS),
  ]);
  const read = (cursor?: string) =>
    fetchSellers({
      ...discoveryFeed(options),
      baseUrl: options.baseUrl ?? DISCOVERY_INDEX_URLS[network],
      model,
      fetch,
      now,
      signal: deadline,
      limit,
      timeoutMs: NETWORK_CATALOG.REQUEST_MS,
      cursor,
    });
  let page = await read();
  const sellers = new Map(page.sellers.map((row) => [row.catalog.nodeId, row]));
  const cursors = new Set<string>();
  while (
    page.next !== null &&
    followPages &&
    cursors.size + 1 < NETWORK_CATALOG.MAX_LOOKUP_PAGES &&
    !cursors.has(page.next)
  ) {
    cursors.add(page.next);
    try {
      page = await read(page.next);
    } catch {
      signal.throwIfAborted();
      operation.report({
        phase: CATALOG_DIAGNOSTICS.phase,
        code: CATALOG_DIAGNOSTICS.code,
        level: DIAGNOSTIC_LEVELS.WARN,
      });
      break;
    }
    for (const row of page.sellers) {
      const held = sellers.get(row.catalog.nodeId);
      if (!held || supersedes(row, held)) sellers.set(row.catalog.nodeId, row);
    }
  }
  const checkedAt = now();
  const rows = [...sellers.values()];
  if (profiles && !signal.aborted)
    for (const seller of rows)
      observeCatalog(profiles, seller.catalog, network);
  const result = project(rows, model, checkedAt, network, choices, listed);
  return {
    state: result.models.length ? CATALOG_STATE.READY : CATALOG_STATE.EMPTY,
    query: model,
    checkedAt,
    models: result.models,
    truncated: result.truncated || page.next !== null,
  };
}

export async function readModelOffers(
  input: Omit<Parameters<typeof fetchSellers>[0], 'cursor' | 'lastSequence'> & {
    network: SolanaNetwork;
  },
): Promise<AnnouncedModel[]> {
  const { network, ...query } = input;
  const { sellers } = await fetchSellers(query);
  return project(sellers, query.model, query.now(), network).models;
}

export interface CatalogBrowseOptions {
  transport?: BuyerTransport;
  baseUrl?: string;
  onReadFailure?: (model: string) => void;
  named?: Set<string>;
  profiles?: CatalogProfiles;
}

export async function browseAnnouncements(
  fetch: DiscoveryFetch,
  now: () => number,
  signal: AbortSignal,
  choices: Map<string, CatalogSellerChoice>,
  network: SolanaNetwork,
  listed?: Set<string>,
  options: CatalogBrowseOptions = {},
): Promise<NetworkCatalog> {
  const names = await fetchModels({
    ...discoveryFeed(options),
    baseUrl: options.baseUrl ?? DISCOVERY_INDEX_URLS[network],
    fetch,
    signal,
    timeoutMs: NETWORK_CATALOG.REQUEST_MS,
  });
  for (const name of names) options.named?.add(name);
  const models: AnnouncedModel[] = [];
  let truncated = names.length > NETWORK_CATALOG.MAX_MODELS;
  let loaded = false;
  const limit = Math.min(names.length, NETWORK_CATALOG.MAX_MODELS);
  const pages: (NetworkCatalog | undefined)[] = [];
  let next = 0;
  let rows = 0;
  async function reader() {
    while (
      !signal.aborted &&
      next < limit &&
      rows < NETWORK_CATALOG.MAX_MODELS
    ) {
      const index = next++;
      try {
        const page = await readAnnouncements(
          fetch,
          names[index]!,
          now,
          signal,
          network,
          choices,
          false,
          undefined,
          listed,
          options,
          undefined,
          options.profiles,
        );
        pages[index] = page;
        rows += page.models.length;
      } catch {
        pages[index] = undefined;
      }
    }
  }
  const concurrency = Math.min(limit, NETWORK_CATALOG.PAGE_CONCURRENCY);
  await Promise.all(Array.from({ length: concurrency }, reader));
  for (const [index, page] of pages.entries()) {
    if (!page) {
      truncated = true;
      options.onReadFailure?.(names[index]!);
      continue;
    }
    loaded = true;
    truncated ||= page.truncated;
    models.push(...page.models);
  }
  truncated ||=
    next < names.length || models.length > NETWORK_CATALOG.MAX_MODELS;
  if (!loaded && names.length) return emptyCatalog(CATALOG_STATE.ERROR);
  const checkedAt = now();
  const live = models
    .filter((row) => row.expiresAt > checkedAt)
    .slice(0, NETWORK_CATALOG.MAX_MODELS);
  return {
    state: live.length ? CATALOG_STATE.READY : CATALOG_STATE.EMPTY,
    query: '',
    checkedAt,
    models: live,
    truncated,
  };
}

export function freshUntil(now: number, until: number) {
  return now < until && now >= until - NETWORK_CATALOG.REFRESH_MS;
}

export function listedTwice(now: () => number) {
  const seen = new Map<string, number>();
  let round = 0;
  let began = 0;
  return {
    rounds: () => round,
    read(listed: ReadonlySet<string>, truncated: boolean) {
      if (
        !truncated &&
        (!round || Math.abs(now() - began) >= NETWORK_CATALOG.ROUND_MS)
      ) {
        round += 1;
        began = now();
      }
      for (const id of listed) {
        seen.delete(id);
        seen.set(id, round);
      }
      const extra = seen.size - NETWORK_CATALOG.MAX_KNOWN_SELLERS;
      for (const [index, [id, last]] of [...seen].entries())
        if (index < extra || last < round - 1) seen.delete(id);
    },
    sellers: () => new Set(seen.keys()),
  };
}

interface Renewed {
  until: number;
  retryAt: number;
  offers: Map<string, CatalogSellerChoice>;
  done: Promise<void>;
}

export function renewalReader(
  read: (
    query: string,
    offers: Map<string, CatalogSellerChoice>,
  ) => Promise<unknown>,
  now: () => number,
) {
  const renewed = new Map<string, Renewed>();
  const start = (query: string) => {
    const offers = new Map<string, CatalogSellerChoice>();
    const next = {
      until: now() + NETWORK_CATALOG.REFRESH_MS,
      retryAt: now() + NETWORK_CATALOG.RETRY_MS,
      offers,
      done: read(query, offers).then(
        () => undefined,
        () => undefined,
      ),
    };
    renewed.delete(query);
    renewed.set(query, next);
    for (const old of [...renewed.keys()].slice(0, -NETWORK_CATALOG.MAX_MODELS))
      renewed.delete(old);
    return next;
  };
  const live = ({ offers }: Renewed, id: string) => {
    const choice = offers.get(id);
    return choice && choice.expiresAt > now() ? { ...choice } : undefined;
  };
  return async function renew(
    query: string,
    id: string,
  ): Promise<CatalogSellerChoice | undefined> {
    const held = renewed.get(query);
    if (held && freshUntil(now(), held.until)) {
      await held.done;
      const found = live(held, id);
      if (found || (!held.offers.has(id) && now() < held.retryAt)) return found;
      if (renewed.get(query) !== held) return renew(query, id);
    }
    const next = start(query);
    await next.done;
    return live(next, id);
  };
}
