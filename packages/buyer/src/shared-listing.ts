import { BUYER_ROUTING_DEFAULTS } from '@gyblos/config/buyer-routing';
import { DiscoveryError, type DiscoveredSeller } from '@gyblos/discovery-http';
import { DISCOVERY_ERROR_CODES } from '@gyblos/discovery-http/constants';
import { PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';

import type { BuyerSelectionConfig } from './selection-config';

interface Listing {
  pages: DiscoveredSeller[][];
  complete: boolean;
  readAt: number;
  sharedUntil: number;
}
type Visit = (entries: DiscoveredSeller[]) => Promise<void>;
type Load = (visit: Visit) => Promise<{ complete: boolean; fetched: boolean }>;

const { queueIndexMs } = BUYER_ROUTING_DEFAULTS;
const now = () => performance.now();
const isLimited = (error: unknown) =>
  error instanceof DiscoveryError &&
  error.code === DISCOVERY_ERROR_CODES.RATE_LIMITED;

export function createSharedListings() {
  const listings = new Map<string, Listing>();
  const recent = ({ request, pinnedNodeId }: BuyerSelectionConfig) => {
    for (const [modelId, { readAt }] of listings)
      if (now() - readAt >= PUBLIC_RECORD_LIMITS.presenceLifetimeMs)
        listings.delete(modelId);
    const held = listings.get(request.selection.modelId);
    const lists = ({ catalog }: DiscoveredSeller) =>
      catalog.nodeId === pinnedNodeId;
    const usable = held?.pages
      .flat()
      .some(pinnedNodeId === undefined ? () => true : lists);
    return usable ? held : undefined;
  };
  const replay = async ({ pages, complete }: Listing, visit: Visit) => {
    for (const entries of pages) await visit(entries);
    return complete;
  };
  return {
    async read(
      config: BuyerSelectionConfig,
      reread: boolean,
      load: Load,
      visit: Visit,
    ) {
      const held = reread ? undefined : recent(config);
      if (held && now() < held.sharedUntil) return replay(held, visit);
      const readAt = now();
      const pages: DiscoveredSeller[][] = [];
      try {
        const { complete, fetched } = await load(async (entries) => {
          pages.push(entries);
          await visit(entries);
        });
        const { modelId } = config.request.selection;
        const newer = (listings.get(modelId)?.readAt ?? 0) > readAt;
        if (fetched && !newer)
          listings.set(modelId, {
            pages,
            complete,
            readAt,
            sharedUntil: readAt + queueIndexMs,
          });
        return complete;
      } catch (error) {
        if (!held || !isLimited(error)) throw error;
        held.sharedUntil = now() + queueIndexMs;
        return replay(held, visit);
      }
    },
  };
}
export type SharedListings = ReturnType<typeof createSharedListings>;
