import type { ModelSelection } from '@gyblos/protocol/control-types';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import {
  catalogRouteName,
  catalogServed,
  catalogSettingsFor,
  routableName,
  type CatalogRoutes,
} from './catalog-routes';
import type { KnownAnswers } from './known-sellers';
import type { ModelRoute } from './model-routes';
import type { BuyerSelectionConfig } from './selection-config';

function knownRoute(
  routes: readonly ModelRoute[],
  selection: ModelSelection,
  maxTokens: number,
): ModelRoute[] {
  const { modelId, variant, quantization } = selection;
  const id = catalogRouteName(selection);
  const taken = (name: string) =>
    routes.some((route) => route.id === name || route.aliases.includes(name));
  if (!routableName(id) || taken(id)) return [];
  const bare =
    variant === null &&
    quantization !== null &&
    routableName(modelId) &&
    !taken(modelId) &&
    !routes.some(
      (route) =>
        route.selection.modelId === modelId &&
        route.id === catalogRouteName(route.selection),
    );
  return [
    {
      id,
      aliases: bare ? [modelId] : [],
      selection: { modelId, variant, quantization },
      maxTokens,
      offers: { free: false, paid: true },
    },
  ];
}

export function withKnownRoutes(
  catalog: CatalogRoutes,
  known: KnownAnswers,
  maxTokens: number,
): CatalogRoutes {
  return {
    async routes() {
      let routes = await catalog.routes();
      for (const { selection } of await known())
        routes = [...routes, ...knownRoute(routes, selection, maxTokens)];
      return routes;
    },
    reread: catalog.reread,
    empty: catalog.empty,
  };
}

export function servedCatalog(
  config: Pick<
    BuyerSelectionConfig,
    | 'request'
    | 'models'
    | 'catalogModels'
    | 'discovery'
    | 'sellers'
    | 'pinnedNodeId'
  >,
  diagnostics?: DiagnosticSink,
  known?: KnownAnswers,
) {
  const { request, models, discovery } = config;
  if (!discovery || !catalogServed(config)) return {};
  const settings = catalogSettingsFor(request, discovery, models, diagnostics);
  return known
    ? {
        catalogRoutes: withKnownRoutes(
          settings.catalogRoutes,
          known,
          request.maxTokens,
        ),
      }
    : settings;
}
