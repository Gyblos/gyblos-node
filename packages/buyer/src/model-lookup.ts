import { setTimeout as delay } from 'node:timers/promises';

import { discoveryFeed, type BuyerTransport } from '@gyblos/config/network';
import type { SellerRequest } from '@gyblos/core/seller-selection';
import { NETWORK_CATALOG } from '@gyblos/node/catalog-constants';
import {
  catalogRouteName,
  type AnnouncedModel,
} from '@gyblos/node/catalog-model';
import { readModelOffers } from '@gyblos/node/catalog-reader';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { readFailures } from './catalog-reread';
import {
  catalogClaims,
  offeredRoutes,
  routableName,
  solanaNetwork,
  withBareAliases,
  type CatalogRoutes,
} from './catalog-routes';
import { BUYER_DISCOVERY, MODEL_LOOKUP } from './constants';
import { requestedRouteFor, spellings, type ModelRoute } from './model-routes';

function modelIds(name: string): string[] {
  return spellings(name)
    .reverse()
    .flatMap((spelling) => {
      const id = spelling.split('@', 1)[0]!;
      const variant = id.lastIndexOf(':');
      return variant > 0 ? [id, id.slice(0, variant)] : [id];
    })
    .filter((id) => routableName(id) && NETWORK_CATALOG.MODEL_PATTERN.test(id));
}

function withFound(
  listed: readonly ModelRoute[],
  found: readonly ModelRoute[],
): ModelRoute[] {
  const taken = new Set(listed.flatMap(({ id, aliases }) => [id, ...aliases]));
  return [
    ...listed.map((route) => {
      const offers = found.find(
        ({ id, selection }) =>
          id === catalogRouteName(route.selection) &&
          selection.modelId === route.selection.modelId,
      )?.offers;
      return offers && route.offers
        ? {
            ...route,
            offers: {
              free: route.offers.free || offers.free,
              paid: route.offers.paid || offers.paid,
            },
          }
        : route;
    }),
    ...found
      .filter(({ id }) => !taken.has(id))
      .map((route) => ({
        ...route,
        aliases: route.aliases.filter((alias) => !taken.has(alias)),
      })),
  ];
}

export function withModelLookup(
  catalog: CatalogRoutes,
  request: Pick<SellerRequest, 'network' | 'maxTokens' | 'maxAtomic'>,
  discovery: { baseUrl: string; transport?: BuyerTransport },
  sink?: DiagnosticSink,
): CatalogRoutes {
  const readFailed = readFailures(sink);
  const emptyReading = (readAt = 0) => ({
    readAt,
    found: [] as AnnouncedModel[],
    looked: new Map<string, Promise<void>>(),
  });
  let reading = emptyReading();
  const current = () => {
    const readAt = catalog.readAt?.();
    if (readAt !== reading.readAt) reading = emptyReading(readAt);
    return reading;
  };
  async function lookUp(model: string, { readAt, found }: typeof reading) {
    const { renewalWaitMs, rereadPageSize, rereadTimeoutMs } = BUYER_DISCOVERY;
    const elapsed = Math.max(0, Date.now() - readAt);
    try {
      await delay(Math.max(0, renewalWaitMs - elapsed));
      const offers = await readModelOffers({
        baseUrl: discovery.baseUrl,
        ...discoveryFeed(discovery),
        model,
        network: solanaNetwork(request.network),
        fetch: globalThis.fetch,
        now: Date.now,
        limit: rereadPageSize,
        timeoutMs: rereadTimeoutMs,
      });
      found.push(...offers);
    } catch {
      readFailed();
    }
  }
  return {
    ...catalog,
    async routes() {
      const listed = await catalog.routes();
      const found = current().found.filter(
        ({ expiresAt }) => expiresAt > Date.now(),
      );
      if (!found.length) return listed;
      const offered = offeredRoutes(
        found,
        catalogClaims(found),
        request.maxTokens,
        request.maxAtomic !== '0',
      );
      return withFound(listed, withBareAliases(offered, found));
    },
    async look(names) {
      const routes = await catalog.routes();
      const here = current();
      const models = names.flatMap((name) => {
        const hidden = requestedRouteFor(routes, name);
        return hidden ? [hidden.selection.modelId] : modelIds(name);
      });
      await Promise.all(
        [...new Set(models)].map((model) => {
          const looked = here.looked.get(model);
          if (looked || here.looked.size >= MODEL_LOOKUP.maxReads)
            return looked;
          const work = lookUp(model, here);
          here.looked.set(model, work);
          return work;
        }),
      );
    },
  };
}
