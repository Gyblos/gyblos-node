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

function solanaNetwork(value: string): SolanaNetwork {
  if (value === DEVNET) return SOLANA_NETWORKS.DEVNET;
  if (value === MAINNET) return SOLANA_NETWORKS.MAINNET;
  throw new Error('Invalid buyer network');
}

export interface CatalogRoutes {
  routes(): Promise<readonly ModelRoute[]>;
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

export function catalogModelRoutes(
  models: readonly AnnouncedModel[],
  maxTokens: number,
  paid = false,
): ModelRoute[] {
  return offeredRoutes(models, catalogClaims(models), maxTokens, paid);
}

function withRetained(
  routes: ModelRoute[],
  held: readonly ModelRoute[],
  failed: ReadonlySet<string>,
  claimed: ReadonlySet<string>,
): ModelRoute[] {
  if (!failed.size) return routes;
  return [
    ...routes,
    ...held.filter(
      (route) => failed.has(route.selection.modelId) && !claimed.has(route.id),
    ),
  ].sort(byName);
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
  let retryAt = 0;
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
  return {
    routes() {
      const current = settings.now();
      if (held && current < held.until) return Promise.resolve(held.routes);
      if (current < retryAt)
        return held
          ? Promise.resolve(held.routes)
          : Promise.reject(new FreeBuyerError(FREE_BUYER_CODES.UNAVAILABLE));
      pending ??= refresh().finally(() => {
        pending = undefined;
      });
      return pending;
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
  diagnostics?: DiagnosticSink,
) {
  return {
    catalogRoutes: catalogRoutesFor(
      solanaNetwork(request.network),
      discovery.baseUrl,
      request.maxTokens,
      request.maxAtomic !== '0',
      diagnostics,
    ),
  };
}

export async function listCatalogRoutes(
  request: Pick<SellerRequest, 'network' | 'maxTokens' | 'maxAtomic'>,
  discovery: { baseUrl: string; paidAuto?: true },
): Promise<readonly ModelRoute[]> {
  const { catalogRoutes } = catalogSettingsFor(request, discovery);
  const visible = routeVisibility(false, discovery.paidAuto === true);
  const routes = (await catalogRoutes.routes()).filter(visible);
  if (!routes.length) throw new FreeBuyerError(FREE_BUYER_CODES.UNAVAILABLE);
  return routes;
}

export async function routedSettings<
  Settings extends {
    models?: readonly ModelRoute[];
    catalogRoutes?: CatalogRoutes;
    routeVisible?: RouteVisible;
  },
>(settings: Settings, signal?: AbortSignal): Promise<Settings> {
  if (!settings.catalogRoutes) return settings;
  if (signal?.aborted) throw signal.reason;
  const models = (
    await untilAborted(settings.catalogRoutes.routes(), signal)
  ).filter(settings.routeVisible ?? (() => true));
  if (!models.length)
    throw new FreeBuyerError(
      FREE_BUYER_CODES.MODEL,
      'model',
      FREE_CHAT_DETAILS.unknownModel([]),
    );
  return { ...settings, models };
}
