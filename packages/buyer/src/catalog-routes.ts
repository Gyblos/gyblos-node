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
import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';
import {
  createDiagnostics,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import {
  BUYER_CATALOG_DIAGNOSTICS,
  BUYER_MODELS,
  CATALOG_ROUTES,
  FREE_BUYER_CODES,
  FREE_CHAT_DETAILS,
} from './constants';
import { FreeBuyerError } from './free-chat-error';
import type { ModelRoute } from './model-routes';
import { routeVisibility, type RouteVisible } from './route-visibility';
import type { BuyerSelectionConfig } from './selection-config';

function solanaNetwork(value: string): SolanaNetwork {
  if (value === DEVNET) return SOLANA_NETWORKS.DEVNET;
  if (value === MAINNET) return SOLANA_NETWORKS.MAINNET;
  throw new Error('Invalid buyer network');
}

export interface CatalogRoutes {
  routes(): Promise<readonly ModelRoute[]>;
  reread?(): Promise<unknown>;
}

type ModelSelection = ModelRoute['selection'];

function catalogRouteName(
  model: Pick<AnnouncedModel, 'modelId' | 'variant' | 'quantization'>,
): string {
  const variant = model.variant ? ':' + model.variant : '';
  const quantization = model.quantization ? '@' + model.quantization : '';
  return model.modelId + variant + quantization;
}

function sameSelection(first: ModelSelection, second: ModelSelection): boolean {
  return (
    first.modelId === second.modelId &&
    first.variant === second.variant &&
    first.quantization === second.quantization
  );
}

function routableName(id: string): boolean {
  return (
    id.length <= BUYER_MODELS.nameCharacters &&
    BUYER_MODELS.namePattern.test(id)
  );
}

function catalogClaims(
  models: readonly AnnouncedModel[],
): Map<string, ModelSelection | null> {
  const selections = new Map<string, ModelSelection | null>();
  for (const model of models) {
    const id = catalogRouteName(model);
    if (!routableName(id)) continue;
    const selection = {
      modelId: model.modelId,
      variant: model.variant,
      quantization: model.quantization,
    };
    const seen = selections.get(id);
    if (seen === undefined) selections.set(id, selection);
    else if (seen && !sameSelection(seen, selection)) selections.set(id, null);
  }
  return selections;
}

function byName(first: ModelRoute, second: ModelRoute): number {
  return first.id < second.id ? -1 : 1;
}

export function catalogServed(
  config: Pick<
    BuyerSelectionConfig,
    'catalogModels' | 'discovery' | 'sellers' | 'pinnedNodeId'
  >,
): boolean {
  if (!config.discovery) return false;
  return (
    config.catalogModels === true ||
    (config.discovery.open === true &&
      config.sellers.length === 0 &&
      !config.pinnedNodeId)
  );
}

export function mergeConfiguredRoutes(
  catalog: readonly ModelRoute[],
  configured: readonly ModelRoute[] = [],
): ModelRoute[] {
  const claimed = new Set(
    configured.flatMap((route) => [route.id, ...route.aliases]),
  );
  const offers = new Map<string, ModelRoute['offers']>();
  for (const route of catalog) offers.set(route.id, route.offers);
  for (const route of catalog)
    for (const alias of route.aliases)
      if (!offers.has(alias)) offers.set(alias, route.offers);
  return [
    ...configured.map((route) =>
      offers.has(route.id) ? { ...route, offers: offers.get(route.id) } : route,
    ),
    ...catalog
      .filter((route) => !claimed.has(route.id))
      .map((route) => ({
        ...route,
        aliases: route.aliases.filter((alias) => !claimed.has(alias)),
      }))
      .sort(byName),
  ];
}

function withConfiguredRoutes(
  catalog: CatalogRoutes,
  configured: readonly ModelRoute[],
): CatalogRoutes {
  return {
    routes: async () =>
      mergeConfiguredRoutes(await catalog.routes(), configured),
    reread: catalog.reread,
  };
}

function offeredRoutes(
  models: readonly AnnouncedModel[],
  claims: Map<string, ModelSelection | null>,
  maxTokens: number,
  paid: boolean,
): ModelRoute[] {
  const freeNames = new Set(
    models
      .filter((model) => model.free)
      .map((model) => catalogRouteName(model)),
  );
  const paidNames = new Set(
    models
      .filter((model) => !model.free)
      .map((model) => catalogRouteName(model)),
  );
  return [...claims]
    .flatMap(([id, selection]) => {
      if (!selection) return [];
      const offers = {
        free: freeNames.has(id),
        paid: paid && paidNames.has(id),
      };
      return offers.free || offers.paid
        ? [{ id, aliases: [], selection, maxTokens, offers }]
        : [];
    })
    .sort(byName);
}

function withBareAliases(
  routes: readonly ModelRoute[],
  models: readonly AnnouncedModel[],
): ModelRoute[] {
  const claims = catalogClaims(models);
  return routes.map((route) => ({
    ...route,
    aliases: bareAliases(route.selection, models, claims),
  }));
}

function bareAliases(
  selection: ModelSelection,
  models: readonly AnnouncedModel[],
  claims: Map<string, ModelSelection | null>,
): string[] {
  if (selection.variant !== null || selection.quantization === null) return [];
  const bare = selection.modelId;
  if (!routableName(bare) || claims.has(bare)) return [];
  const names = new Set(
    models.filter((model) => model.modelId === bare).map(catalogRouteName),
  );
  return names.size === 1 ? [bare] : [];
}

function rememberedModels(
  models: readonly AnnouncedModel[],
  previous: readonly AnnouncedModel[],
  failed: ReadonlySet<string>,
): AnnouncedModel[] {
  return [...models, ...previous.filter((model) => failed.has(model.modelId))];
}

function withRetained(
  routes: ModelRoute[],
  held: readonly ModelRoute[],
  failed: ReadonlySet<string>,
  claimed: ReadonlySet<string>,
  models: readonly AnnouncedModel[],
): ModelRoute[] {
  return withBareAliases(
    [
      ...routes,
      ...held.filter(
        (route) =>
          failed.has(route.selection.modelId) && !claimed.has(route.id),
      ),
    ].sort(byName),
    models,
  );
}

function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    void work.then(resolve, reject);
    if (signal.aborted) reject(signal.reason);
    else
      signal.addEventListener('abort', () => reject(signal.reason), {
        once: true,
      });
  });
}

export function createCatalogRoutes(settings: {
  read: (
    signal: AbortSignal,
    onReadFailure: (model: string) => void,
  ) => Promise<NetworkCatalog>;
  now: () => number;
  maxTokens: number;
  paid?: boolean;
  readMs?: number;
  diagnostics?: DiagnosticSink;
}): CatalogRoutes {
  let held: { until: number; routes: readonly ModelRoute[] } | undefined;
  let remembered: readonly AnnouncedModel[] = [];
  let retryAt = 0;
  let rereadAt = 0;
  let pending: Promise<readonly ModelRoute[]> | undefined;
  const diagnostics = createDiagnostics({
    component: BUYER_CATALOG_DIAGNOSTICS.component,
    operation: BUYER_CATALOG_DIAGNOSTICS.operation,
    phases: [BUYER_CATALOG_DIAGNOSTICS.phases.REFRESH],
    codes: [BUYER_CATALOG_DIAGNOSTICS.codes.REFRESH_FAILED],
    sink: settings.diagnostics,
  });
  const refresh = async () => {
    const signal = AbortSignal.timeout(
      settings.readMs ?? CATALOG_ROUTES.readMs,
    );
    const failed = new Set<string>();
    try {
      const catalog = await untilAborted(
        settings.read(signal, (model) => {
          failed.add(model);
        }),
        signal,
      );
      if (signal.aborted || catalog.state === CATALOG_STATE.ERROR)
        throw new FreeBuyerError(FREE_BUYER_CODES.UNAVAILABLE);
      const claims = catalogClaims(catalog.models);
      remembered = rememberedModels(catalog.models, remembered, failed);
      const routes = withRetained(
        offeredRoutes(
          catalog.models,
          claims,
          settings.maxTokens,
          settings.paid === true,
        ),
        held?.routes ?? [],
        failed,
        new Set(claims.keys()),
        remembered,
      );
      held = { until: settings.now() + CATALOG_ROUTES.refreshMs, routes };
      return routes;
    } catch (error) {
      retryAt = settings.now() + CATALOG_ROUTES.retryMs;
      diagnostics.start().report({
        phase: BUYER_CATALOG_DIAGNOSTICS.phases.REFRESH,
        code: BUYER_CATALOG_DIAGNOSTICS.codes.REFRESH_FAILED,
        level: DIAGNOSTIC_LEVELS.WARN,
      });
      if (held) return held.routes;
      throw error instanceof FreeBuyerError
        ? error
        : new FreeBuyerError(FREE_BUYER_CODES.UNAVAILABLE);
    }
  };
  const read = () =>
    (pending ??= refresh().finally(() => {
      pending = undefined;
    }));
  return {
    routes() {
      const current = settings.now();
      if (held && current < held.until) return Promise.resolve(held.routes);
      if (current < retryAt)
        return held
          ? Promise.resolve(held.routes)
          : Promise.reject(new FreeBuyerError(FREE_BUYER_CODES.UNAVAILABLE));
      return read();
    },
    async reread() {
      const current = settings.now();
      if (!pending && current < Math.max(retryAt, rereadAt)) return;
      rereadAt = current + CATALOG_ROUTES.rereadMs;
      await read();
    },
  };
}

function catalogRoutesFor(
  network: SolanaNetwork,
  baseUrl: string,
  maxTokens: number,
  paid: boolean,
  diagnostics?: DiagnosticSink,
): CatalogRoutes {
  return createCatalogRoutes({
    read: (signal, onReadFailure) =>
      browseAnnouncements(
        globalThis.fetch,
        () => Date.now(),
        signal,
        new Map(),
        network,
        undefined,
        { baseUrl, onReadFailure },
      ),
    now: () => Date.now(),
    maxTokens,
    paid,
    diagnostics,
  });
}

export function catalogSettingsFor(
  request: Pick<SellerRequest, 'network' | 'maxTokens' | 'maxAtomic'>,
  discovery: { baseUrl: string },
  configured: readonly ModelRoute[] = [],
  diagnostics?: DiagnosticSink,
) {
  return {
    catalogRoutes: withConfiguredRoutes(
      catalogRoutesFor(
        solanaNetwork(request.network),
        discovery.baseUrl,
        request.maxTokens,
        request.maxAtomic !== '0',
        diagnostics,
      ),
      configured,
    ),
  };
}

export async function listCatalogRoutes(
  request: Pick<SellerRequest, 'network' | 'maxTokens' | 'maxAtomic'>,
  discovery: { baseUrl: string; paidAuto?: true },
  configured: readonly ModelRoute[] = [],
): Promise<readonly ModelRoute[]> {
  const { catalogRoutes } = catalogSettingsFor(request, discovery, configured);
  const routes = (await catalogRoutes.routes()).filter(
    routeVisibility(false, discovery.paidAuto === true),
  );
  if (!routes.length) throw new FreeBuyerError(FREE_BUYER_CODES.UNAVAILABLE);
  return routes;
}

export async function withReread<T>(
  catalog: CatalogRoutes | undefined,
  signal: AbortSignal,
  attempt: () => Promise<T>,
): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    if (
      !catalog?.reread ||
      !(error instanceof FreeBuyerError) ||
      error.code !== FREE_BUYER_CODES.MODEL
    )
      throw error;
    await untilAborted(catalog.reread(), signal);
    return attempt();
  }
}

export async function routedSettings<
  Settings extends {
    models?: readonly ModelRoute[];
    catalogRoutes?: CatalogRoutes;
    routeVisible?: RouteVisible;
    freeOnlyCaller?: boolean;
  },
>(settings: Settings, signal?: AbortSignal): Promise<Settings> {
  if (!settings.catalogRoutes) return settings;
  if (signal?.aborted) throw signal.reason;
  const models = (await untilAborted(settings.catalogRoutes.routes(), signal))
    .filter(settings.routeVisible ?? routeVisibility(true, false))
    .map((route) =>
      (settings.freeOnlyCaller ?? true) ? { ...route, freeOnly: true } : route,
    );
  if (!models.length)
    throw new FreeBuyerError(
      FREE_BUYER_CODES.MODEL,
      'model',
      FREE_CHAT_DETAILS.unknownModel([]),
    );
  return { ...settings, models };
}
