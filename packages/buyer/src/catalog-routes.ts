import {
  DEVNET,
  MAINNET,
  SOLANA_NETWORKS,
  type SolanaNetwork,
} from '@gyblos/config/network';
import type { SellerRequest } from '@gyblos/core/seller-selection';
import {
  CATALOG_STATE,
  type AnnouncedModel,
  type NetworkCatalog,
} from '@gyblos/node/catalog-model';
import { browseAnnouncements } from '@gyblos/node/catalog-reader';

import {
  BUYER_MODELS,
  CATALOG_ROUTES,
  FREE_BUYER_CODES,
  FREE_CHAT_DETAILS,
} from './constants';
import { FreeBuyerError } from './free-chat-error';
import type { ModelRoute } from './model-routes';

function solanaNetwork(value: string): SolanaNetwork {
  if (value === DEVNET) return SOLANA_NETWORKS.DEVNET;
  if (value === MAINNET) return SOLANA_NETWORKS.MAINNET;
  throw new Error('Invalid buyer network');
}

export interface CatalogRoutes {
  routes(): Promise<readonly ModelRoute[]>;
}

export function catalogRouteName(
  model: Pick<AnnouncedModel, 'modelId' | 'variant' | 'quantization'>,
): string {
  const variant = model.variant ? ':' + model.variant : '';
  const quantization = model.quantization ? '@' + model.quantization : '';
  return model.modelId + variant + quantization;
}

export function catalogModelRoutes(
  models: readonly AnnouncedModel[],
  maxTokens: number,
): ModelRoute[] {
  const routes = new Map<string, ModelRoute>();
  for (const model of models) {
    const id = catalogRouteName(model);
    if (
      !model.free ||
      routes.has(id) ||
      id.length > BUYER_MODELS.nameCharacters ||
      !BUYER_MODELS.namePattern.test(id)
    )
      continue;
    routes.set(id, {
      id,
      aliases: [],
      selection: {
        modelId: model.modelId,
        variant: model.variant,
        quantization: model.quantization,
      },
      maxTokens,
    });
  }
  return [...routes.values()];
}

export function createCatalogRoutes(settings: {
  read: () => Promise<NetworkCatalog>;
  now: () => number;
  maxTokens: number;
}): CatalogRoutes {
  let held: { until: number; routes: readonly ModelRoute[] } | undefined;
  let pending: Promise<readonly ModelRoute[]> | undefined;
  const refresh = async () => {
    try {
      const catalog = await settings.read();
      if (catalog.state === CATALOG_STATE.ERROR)
        throw new FreeBuyerError(FREE_BUYER_CODES.UNAVAILABLE);
      const routes = catalogModelRoutes(catalog.models, settings.maxTokens);
      held = { until: settings.now() + CATALOG_ROUTES.refreshMs, routes };
      return routes;
    } catch (error) {
      if (held) return held.routes;
      throw error instanceof FreeBuyerError
        ? error
        : new FreeBuyerError(FREE_BUYER_CODES.UNAVAILABLE);
    } finally {
      pending = undefined;
    }
  };
  return {
    routes() {
      if (held && settings.now() < held.until)
        return Promise.resolve(held.routes);
      pending ??= refresh();
      return pending;
    },
  };
}

export function catalogRoutesFor(
  network: SolanaNetwork,
  baseUrl: string,
  maxTokens: number,
): CatalogRoutes {
  return createCatalogRoutes({
    read: () =>
      browseAnnouncements(
        globalThis.fetch,
        () => Date.now(),
        new AbortController().signal,
        new Map(),
        network,
        undefined,
        { baseUrl, concurrency: CATALOG_ROUTES.concurrency },
      ),
    now: () => Date.now(),
    maxTokens,
  });
}

export function catalogSettingsFor(
  request: Pick<SellerRequest, 'network' | 'maxTokens'>,
  discovery: { baseUrl: string },
) {
  return {
    catalogRoutes: catalogRoutesFor(
      solanaNetwork(request.network),
      discovery.baseUrl,
      request.maxTokens,
    ),
  };
}

export async function routedSettings<
  Settings extends {
    models?: readonly ModelRoute[];
    catalogRoutes?: CatalogRoutes;
  },
>(settings: Settings): Promise<Settings> {
  if (!settings.catalogRoutes) return settings;
  const models = await settings.catalogRoutes.routes();
  if (!models.length)
    throw new FreeBuyerError(
      FREE_BUYER_CODES.MODEL,
      'model',
      FREE_CHAT_DETAILS.unknownModel([]),
    );
  return { ...settings, models };
}
