import { BUYER_TRANSPORT, discoveryFeed } from '@gyblos/config/network';
import { fetchModels, type DiscoveryFetch } from '@gyblos/discovery-http';
import { primaryRelayUrl } from '@gyblos/transport-iroh/endpoint';

import { BUYER_DISCOVERY, BUYER_SELECTION_CODES } from './constants';
import type { discoverBuyerSellers, DiscoverOptions } from './discovery';
import { type BuyerDiscoveryConfig } from './discovery-config';
import { readDeadline } from './discovery-read';
import { pinnedRoute } from './discovery-routes';
import { verifyBuyerIdentity } from './identity';
import {
  BuyerSelectionError,
  type StaticControlSeller,
} from './selection-config';
import type { PreparedBuyerSelection } from './selection-runtime';

async function findDiscoveryTarget(
  discovery: BuyerDiscoveryConfig,
  primary: string,
  request: DiscoveryFetch,
  signal: AbortSignal,
  find: (
    modelId: string,
    fetch: DiscoveryFetch,
  ) => Promise<StaticControlSeller | undefined>,
) {
  let remaining: number = BUYER_DISCOVERY.recoveryReads;
  const fetch: DiscoveryFetch = (url, init) => {
    signal.throwIfAborted();
    if (--remaining < 0)
      throw new BuyerSelectionError(BUYER_SELECTION_CODES.DISCOVERY_LIMIT);
    return request(url, init);
  };
  try {
    const match = await find(primary, fetch);
    if (match || !remaining) return match;
    const others = await fetchModels({
      baseUrl: discovery.baseUrl,
      ...discoveryFeed(discovery),
      fetch,
      signal,
    });
    for (const model of others) {
      if (!remaining) break;
      if (model === primary) continue;
      const seller = await find(model, fetch);
      if (seller) return seller;
    }
  } catch (error) {
    if (remaining < 0)
      throw new BuyerSelectionError(BUYER_SELECTION_CODES.DISCOVERY_LIMIT);
    throw error;
  }
}

export function recoveryFor(discover: typeof discoverBuyerSellers) {
  return async function resolve(
    {
      config,
      discovery: state,
      identity,
    }: Pick<PreparedBuyerSelection, 'config' | 'discovery' | 'identity'>,
    { nodeId, owner }: Pick<StaticControlSeller, 'nodeId' | 'owner'>,
    options: Partial<Pick<DiscoverOptions, 'fetch' | 'signal' | 'now'>> = {},
  ): Promise<StaticControlSeller | undefined> {
    const discovery = config.discovery;
    const configured = config.sellers.find(
      (seller) => seller.nodeId === nodeId,
    );
    if (
      (configured && configured.owner !== owner) ||
      (!configured && !(discovery?.open && config.identity && identity)) ||
      (config.identity && !identity)
    )
      return;
    const signal = readDeadline(options);
    signal.throwIfAborted();
    const seller: StaticControlSeller = configured ?? {
      nodeId,
      owner,
      relayUrl: null,
      directAddresses: [],
    };
    if (!(await verifyBuyerIdentity(identity, seller, signal))) return;
    signal.throwIfAborted();
    if (configured) {
      const fixed = pinnedRoute(
        configured,
        discovery?.transport ?? BUYER_TRANSPORT.AUTO,
      );
      if (fixed || configured.manualTrust || configured.httpsOrigin)
        return fixed;
    }
    if (
      !discovery?.transport ||
      discovery.transport === BUYER_TRANSPORT.IROH ||
      !state
    )
      return;
    const { request } = config;
    const find = async (modelId: string, fetch: DiscoveryFetch) => {
      const selection = { ...request.selection, modelId };
      const found = await discover(
        {
          ...config,
          discovery,
          sellers: [seller],
          pinnedNodeId: nodeId,
          request: { ...request, selection },
        },
        state,
        {
          fetch,
          now: options.now,
          signal,
          allowOpen: false,
          verifyIdentity: async (candidate) => candidate === seller,
        },
      );
      return found.sellers[0];
    };
    const result = await findDiscoveryTarget(
      discovery,
      request.selection.modelId,
      options.fetch ?? globalThis.fetch,
      signal,
      find,
    );
    if (!configured && result && (!result.httpsOrigin || result.irohAvailable))
      return { ...result, relayUrl: primaryRelayUrl() };
    return result;
  };
}
