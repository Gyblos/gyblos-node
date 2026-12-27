// How one selection is set up: the policy for this request and route, and the sellers discovery confirms.
import { BUYER_TRANSPORT } from '@gyblos/config/network';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';
import { REQUEST_TIMING } from '@gyblos/node/request-timing-constants';
import { timedStep } from '@gyblos/runtime/request-timing';
import { primaryRelayUrl } from '@gyblos/transport-iroh/endpoint';

import { discoverBuyerSellers, type DiscoverOptions } from './discovery';
import type { FreeSelectionOptions, PreparedSelection } from './free-selection';
import { rememberedFor } from './selection-cache';
import type { BuyerSelectionConfig, QuestionBound } from './selection-config';

// Resolve configured sellers and opt-in index candidates through the verified discovery path.
export async function withDiscovered(
  prepared: PreparedSelection,
  base: ReturnType<typeof routedPolicy>,
  options: DiscoverOptions,
  excluded: ReadonlySet<string> | undefined,
  { known, renewal }: Pick<FreeSelectionOptions, 'known' | 'renewal'> = {},
) {
  const configured = base.discovery;
  const found = prepared.discovery;
  if (!configured || !found) return base;
  const open = configured.open && excluded;
  return timedStep({ phase: REQUEST_TIMING.phases.CATALOG }, () =>
    discoverBuyerSellers({ ...base, discovery: configured }, found, {
      ...options,
      known,
      listings: rememberedFor(prepared.stats).listings,
      ...renewal?.reading(),
      allowOpen: Boolean(open),
      excluded,
      ...(open &&
        configured.transport !== BUYER_TRANSPORT.HTTPS && {
          openRelay: primaryRelayUrl(),
        }),
    }).catch((error: unknown) => {
      options.signal?.throwIfAborted();
      if (renewal) return renewal.failed(error);
      throw error;
    }),
  );
}

// The policy one selection runs on: this request, the sellers not excluded, and the route's pin and
// previous seller.
export function routedPolicy(
  policy: BuyerSelectionConfig,
  excluded: ReadonlySet<string>,
  request: BuyerSelectionConfig['request'],
  route?: SelectionRoute,
) {
  return {
    ...policy,
    ...(route && 'pinnedNodeId' in route
      ? { pinnedNodeId: route.pinnedNodeId }
      : {}),
    ...(route?.previousSeller ? { previousSeller: route.previousSeller } : {}),
    ...(route?.warmSeller ? { warmSeller: route.warmSeller } : {}),
    ...(route?.awaitClosed ? { awaitClosed: route.awaitClosed } : {}),
    ...(route?.question ? { question: route.question } : {}),
    request,
    sellers: policy.sellers.filter((seller) => !excluded.has(seller.nodeId)),
  };
}
export interface SelectionRoute {
  pinnedNodeId?: string;
  waitingFor?: string;
  previousSeller?: string;
  warmSeller?: string;
  // Admit identity-verified sellers from the index.
  open?: true;
  awaitClosed?: true;
  question?: QuestionBound | undefined;
}

export function withQuestion<T>(
  select: BuyerRoutePorts<T>['select'],
  question: QuestionBound,
): BuyerRoutePorts<T>['select'] {
  return (excluded, signal, route) =>
    select(
      excluded,
      signal,
      route.maxAtomic === undefined ? { ...route, question } : route,
    );
}
