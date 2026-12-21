// How one selection is set up: the policy for this request and route, and the sellers discovery confirms.
import { setTimeout as delay } from 'node:timers/promises';

import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';
import { REQUEST_TIMING } from '@gyblos/node/request-timing-constants';
import { timedStep } from '@gyblos/runtime/request-timing';
import { primaryRelayUrl } from '@gyblos/transport-iroh/endpoint';

import { BUYER_DISCOVERY } from './constants';
import { discoverBuyerSellers, type DiscoverOptions } from './discovery';
import type { PreparedSelection } from './free-selection';
import { indexCapture } from './index-capture';
import type { BuyerSelectionConfig, QuestionBound } from './selection-config';

// Resolve configured sellers and opt-in index candidates through the verified discovery path.
export async function withDiscovered(
  prepared: PreparedSelection,
  base: ReturnType<typeof routedPolicy>,
  options: DiscoverOptions,
  excluded: ReadonlySet<string> | undefined,
) {
  const configured = base.discovery;
  const found = prepared.discovery;
  if (!configured || !found) return base;
  const open = configured.open && excluded;
  return timedStep({ phase: REQUEST_TIMING.phases.CATALOG }, () =>
    discoverBuyerSellers({ ...base, discovery: configured }, found, {
      ...options,
      ...(open ? { openRelay: primaryRelayUrl(), excluded } : {}),
    }),
  );
}

const renewalPause = (ms: number, signal: AbortSignal) =>
  delay(ms, undefined, { signal });

export async function indexedSellers(
  prepared: PreparedSelection,
  base: ReturnType<typeof routedPolicy>,
  options: DiscoverOptions & { signal: AbortSignal },
  excluded: ReadonlySet<string>,
  route?: SelectionRoute,
) {
  const { signal } = options;
  const read = async (
    extra: Pick<DiscoverOptions, 'renewalPause' | 'pageSize'>,
  ) => {
    const indexed = indexCapture();
    const { verified, indexRead } = indexed;
    const config = await withDiscovered(
      prepared,
      base,
      { ...options, verified, indexRead, ...extra },
      route?.open ? excluded : undefined,
    );
    return { config, indexed };
  };
  const { config, indexed } = await read(
    route?.fallbackNext ? {} : { renewalPause },
  );
  const winner: typeof indexed.winner = (won, seller) => ({
    ...indexed.winner(won, seller),
    relist: async () => {
      await renewalPause(BUYER_DISCOVERY.renewalWaitMs, signal);
      try {
        const again = await read({ pageSize: BUYER_DISCOVERY.rereadPageSize });
        const { listed, indexPartial } = again.indexed.winner(won, seller);
        return { listed, indexPartial };
      } catch {
        signal.throwIfAborted();
        return {};
      }
    },
  });
  return { config, indexedWinner: winner };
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
  fallbackNext?: true;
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
