import { solanaChain } from '@gyblos/config/chain';
import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { fetchSellers } from '@gyblos/discovery-http';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';

import { HOST, LIMITS } from '../constants';
import { allowedModels, type FreeNode, type Listing } from '../contract';

export interface Offer extends FreeNode {
  trial: boolean;
  priceCeilings: Listing['models'][number]['pricing'];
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
        row.nodeId === node &&
        row.policy &&
        row.models.some((entry) => entry.modelId === id),
    );
    const model = listing?.models.find(
      (entry, index) =>
        entry.modelId === id &&
        listing.policy?.offers[index]?.acceptsGyblosCredits === true &&
        entry.variant === null &&
        entry.quantization === null &&
        entry.reasoning.includes(REASONING_LEVELS.OFF),
    );
    if (!model) continue;
    const { inputAtomicPerMtok, outputAtomicPerMtok } = model.pricing;
    if (inputAtomicPerMtok === HOST.zero && outputAtomicPerMtok === HOST.zero)
      continue;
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
async function listings(model: string, includePolicy: boolean) {
  const result = await fetchSellers({
    baseUrl: solanaChain(SOLANA_NETWORKS.MAINNET).discoveryUrl,
    fetch,
    model,
    includePolicy,
    now: Date.now,
    timeoutMs: LIMITS.metadataTimeout,
  });
  return result.sellers.map(({ catalog, policy }) => ({ ...catalog, policy }));
}
export function catalog(free: FreeNode[], welcome: boolean) {
  const ids = [
    ...new Set([
      ...free.map((item) => item.id),
      ...(welcome ? WELCOME_NODES.map((item) => item.id) : []),
    ]),
  ];
  let listing: Promise<Offer[]> | undefined;
  let expires = 0;
  return () => {
    if (listing && Date.now() < expires) return listing;
    expires = Date.now() + HOST.cacheMs;
    listing = Promise.all(
      ids.map((id) =>
        listings(id, !free.some((item) => item.id === id)).catch(() => []),
      ),
    ).then((results) => offersFrom(free, results.flat(), welcome));
    return listing;
  };
}
