import { randomInt } from 'node:crypto';

import { discoveryFeed } from '@gyblos/config/network';
import { fetchSellers, type DiscoveredSeller } from '@gyblos/discovery-http';

import { BUYER_DISCOVERY, BUYER_SELECTION } from './constants';
import type { DiscoverOptions } from './discovery';
import { discoveryScope, type BuyerDiscoveryConfig } from './discovery-config';
import { readIndexPages } from './discovery-pages';
import type { BuyerSelectionConfig } from './selection-config';

export const cryptoRandom = () =>
  randomInt(BUYER_SELECTION.randomRange) / BUYER_SELECTION.randomRange;
export const readDeadline = ({
  timeoutMs = BUYER_DISCOVERY.timeoutMs,
  signal,
}: Pick<DiscoverOptions, 'timeoutMs' | 'signal'>) =>
  AbortSignal.any([
    AbortSignal.timeout(timeoutMs),
    ...(signal ? [signal] : []),
  ]);

export async function readAllPages(
  config: BuyerSelectionConfig & { discovery: BuyerDiscoveryConfig },
  options: DiscoverOptions,
  now: () => number,
  signal: AbortSignal,
  visit: (entries: DiscoveredSeller[]) => Promise<void>,
) {
  let fetched = true;
  const read = async (cursor: string | undefined) => {
    signal.throwIfAborted();
    const limit = options.pageSize ?? BUYER_DISCOVERY.pageSize;
    let kept = true;
    const page = () => {
      kept = false;
      return fetchSellers({
        baseUrl: config.discovery.baseUrl,
        ...discoveryFeed(config.discovery),
        model: config.request.selection.modelId,
        fetch: options.fetch,
        now,
        signal,
        timeoutMs: options.timeoutMs ?? BUYER_DISCOVERY.timeoutMs,
        limit,
        cursor,
      });
    };
    const key = `${limit} ${cursor ?? ''}`;
    const scope =
      discoveryScope(config.discovery, config.request.selection.modelId) +
      ' ' +
      key;
    const found = await (options.page?.(scope, page) ?? page());
    if (
      kept &&
      found.sellers.some(
        ({ catalog, presence }) =>
          catalog.expiresAt <= now() || presence.expiresAt <= now(),
      )
    )
      return page();
    if (kept) fetched = false;
    return found;
  };
  const load = async (show: (entries: DiscoveredSeller[]) => Promise<void>) => {
    const { complete } = await readIndexPages(
      read,
      config.discovery.maxPages,
      options.random ?? cryptoRandom,
      async (entries) => {
        for (const { catalog } of entries) options.seen?.add(catalog.nodeId);
        await show(entries);
      },
    );
    return { complete, fetched };
  };
  const reread = options.pageSize !== undefined;
  const complete = options.listings
    ? await options.listings.read(
        config,
        { reread, at: now, askedAt: options.askedAt },
        load,
        visit,
      )
    : (await load(visit)).complete;
  options.indexRead?.(complete);
  return complete;
}
