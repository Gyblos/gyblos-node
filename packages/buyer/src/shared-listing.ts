import { BUYER_ROUTING_DEFAULTS } from '@gyblos/config/buyer-routing';
import { DiscoveryError, type DiscoveredSeller } from '@gyblos/discovery-http';
import { DISCOVERY_ERROR_CODES } from '@gyblos/discovery-http/constants';
import { PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';

import { discoveryScope } from './discovery-config';
import type { BuyerSelectionConfig } from './selection-config';

interface Listing {
  pages: DiscoveredSeller[][];
  complete: boolean;
  readAt: number;
  sharedUntil: number;
  limited?: true;
}
type Visit = (entries: DiscoveredSeller[]) => Promise<void>;
type Load = (visit: Visit) => Promise<{ complete: boolean; fetched: boolean }>;

const { queueIndexMs } = BUYER_ROUTING_DEFAULTS;
const now = () => performance.now();
const live = (at: number) => (entry: DiscoveredSeller) =>
  entry.catalog.expiresAt > at && entry.presence.expiresAt > at;
const isLimited = (error: unknown) =>
  error instanceof DiscoveryError &&
  error.code === DISCOVERY_ERROR_CODES.RATE_LIMITED;
const listingKey = ({ discovery, request }: BuyerSelectionConfig) =>
  discoveryScope(discovery, request.selection.modelId);

export function createSharedListings() {
  const listings = new Map<string, Listing>();
  const recent = (config: BuyerSelectionConfig, at: number) => {
    for (const [modelId, { readAt }] of listings)
      if (now() - readAt >= PUBLIC_RECORD_LIMITS.presenceLifetimeMs)
        listings.delete(modelId);
    const held = listings.get(listingKey(config));
    const { pinnedNodeId } = config;
    const lists = ({ catalog }: DiscoveredSeller) =>
      catalog.nodeId === pinnedNodeId;
    const pages = held?.pages.map((entries) => entries.filter(live(at))) ?? [];
    const usable = pages
      .flat()
      .some(pinnedNodeId === undefined ? () => true : lists);
    return held && usable ? { held, pages } : undefined;
  };
  return {
    async read(
      config: BuyerSelectionConfig,
      {
        reread,
        at,
        askedAt = Infinity,
      }: { reread: boolean; at: () => number; askedAt?: number | undefined },
      load: Load,
      visit: Visit,
    ) {
      const usable = () => (reread ? undefined : recent(config, at()));
      const shared = usable();
      const replay = async ({ pages, held }: NonNullable<typeof shared>) => {
        for (const entries of pages) await visit(entries);
        return held.complete;
      };
      const shares = ({ held }: NonNullable<typeof shared>) =>
        now() < held.sharedUntil && (held.limited || held.readAt >= askedAt);
      if (shared && shares(shared)) return replay(shared);
      const readAt = now();
      const pages: DiscoveredSeller[][] = [];
      try {
        const { complete, fetched } = await load(async (entries) => {
          pages.push(entries);
          await visit(entries);
        });
        const key = listingKey(config);
        const newer = (listings.get(key)?.readAt ?? 0) > readAt;
        if (fetched && !newer)
          listings.set(key, {
            pages,
            complete,
            readAt,
            sharedUntil: readAt + queueIndexMs,
          });
        return complete;
      } catch (error) {
        const last = isLimited(error) ? usable() : undefined;
        if (!last) throw error;
        last.held.sharedUntil = now() + queueIndexMs;
        last.held.limited = true;
        return replay(last);
      }
    },
  };
}
export type SharedListings = ReturnType<typeof createSharedListings>;
