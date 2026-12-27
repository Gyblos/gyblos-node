import { BUYER_DISCOVERY } from '@gyblos/buyer/constants';
import { solanaChain } from '@gyblos/config/chain';
import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import {
  buyerTransport,
  discoveryFeed,
  SOLANA_NETWORKS,
  type BuyerTransport,
} from '@gyblos/config/network';
import { fetchSellers } from '@gyblos/discovery-http';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';

import { HOST, LIMITS } from '../constants';
import { allowedModels, type FreeNode, type Listing } from '../contract';

export interface Offer extends FreeNode {
  trial: boolean;
  priceCeilings: { inputAtomicPerMtok: string; outputAtomicPerMtok: string };
}
export function offersFrom(free: FreeNode[], rows: Listing[], trial: boolean) {
  const available = new Set(allowedModels(free, rows));
  const offers: Offer[] = free
    .filter((item) => available.has(item.id))
    .map((item) => ({
      ...item,
      trial: false,
      priceCeilings: {
        inputAtomicPerMtok: HOST.zero,
        outputAtomicPerMtok: HOST.zero,
      },
    }));
  if (!trial) return offers;
  for (const { id, node } of WELCOME_NODES) {
    if (free.some((item) => item.id === id)) continue;
    const listing = rows.find(
      (row) =>
        row.nodeId === node && row.models.some((entry) => entry.modelId === id),
    );
    const model = listing?.models.find(
      (entry) =>
        entry.modelId === id &&
        entry.variant === null &&
        entry.quantization === null &&
        entry.reasoning.includes(REASONING_LEVELS.OFF),
    );
    if (!model) continue;
    const { inputAtomicPerMtok, outputAtomicPerMtok } = model.pricing;
    offers.push({
      id,
      node,
      quantization: null,
      variant: null,
      trial: true,
      priceCeilings: { inputAtomicPerMtok, outputAtomicPerMtok },
    });
  }
  return offers;
}
async function listings(
  model: string,
  node: string,
  transport: BuyerTransport,
) {
  const signal = AbortSignal.timeout(LIMITS.metadataTimeout);
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < BUYER_DISCOVERY.maxPages; page++) {
    const { sellers, next } = await fetchSellers({
      baseUrl: solanaChain(SOLANA_NETWORKS.MAINNET).discoveryUrl,
      fetch,
      ...discoveryFeed({ transport }),
      model,
      now: Date.now,
      limit: BUYER_DISCOVERY.pageSize,
      cursor,
      signal,
      timeoutMs: LIMITS.metadataTimeout,
    });
    const pinned = sellers.find(({ catalog }) => catalog.nodeId === node);
    if (pinned) return [pinned.catalog];
    if (!next || seen.has(next)) break;
    seen.add(next);
    cursor = next;
  }
  return [];
}
export function catalog(free: FreeNode[], welcome: boolean) {
  const transport = buyerTransport(process.env);
  const targets = new Map(
    [...(welcome ? WELCOME_NODES : []), ...free].map(({ id, node }) => [
      id,
      node,
    ]),
  );
  let listing: Promise<Offer[]> | undefined;
  let expires = 0;
  return () => {
    if (listing && Date.now() < expires) return listing;
    expires = Date.now() + HOST.cacheMs;
    listing = Promise.all(
      Array.from(targets, ([id, node]) =>
        listings(id, node, transport).catch(() => []),
      ),
    ).then((results) => offersFrom(free, results.flat(), welcome));
    return listing;
  };
}
