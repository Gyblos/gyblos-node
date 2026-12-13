import { autoMayPayFor } from '@gyblos/core/auto-policy';

import type { ModelRoute } from './model-routes';

export type RouteVisible = (route: ModelRoute) => boolean;

export function routeVisibility(
  freeOnly: boolean,
  paidAuto: boolean,
): RouteVisible {
  return (route) => {
    if (!route.offers || route.offers.free) return true;
    return !freeOnly && autoMayPayFor(route.selection.modelId, paidAuto);
  };
}
