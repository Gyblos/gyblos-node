import { solanaChain } from '@gyblos/config/chain';
import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import {
  BUYER_TRANSPORT,
  buyerTransport,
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
async function listings(model: string, transport: BuyerTransport) {
  const result = await fetchSellers({
    baseUrl: solanaChain(SOLANA_NETWORKS.MAINNET).discoveryUrl,
    fetch,
    auto: transport === BUYER_TRANSPORT.AUTO,
    https: transport === BUYER_TRANSPORT.HTTPS,
    model,
    now: Date.now,
    timeoutMs: LIMITS.metadataTimeout,
  });
  return result.sellers.map((seller) => seller.catalog);
}
export function catalog(free: FreeNode[], welcome: boolean) {
  const transport = buyerTransport(process.env);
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
      ids.map((id) => listings(id, transport).catch(() => [])),
    ).then((results) => offersFrom(free, results.flat(), welcome));
    return listing;
  };
}
