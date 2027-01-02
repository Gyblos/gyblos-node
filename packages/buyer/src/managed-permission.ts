import { createHash } from 'node:crypto';

import { MAINNET, MAINNET_USDC } from '@gyblos/config/network';
import type { BuyerApiKeyOperation } from '@gyblos/node/buyer-api-keys';
import { buyerKeyFail } from '@gyblos/protocol/buyer-api-keys';
import type {
  SignedOfferV2,
  TokenPricesV2,
} from '@gyblos/protocol/control-types';

export interface ManagedLimit {
  requestId: string;
  seller: string;
  model: string;
  maximum: string;
  requestedMaximum: string;
  prices: TokenPricesV2;
}

export function managedBinding({
  requestId,
  seller,
  model,
  requestedMaximum,
  prices,
}: ManagedLimit) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        requestId,
        seller,
        model,
        requestedMaximum,
        prices.inputAtomicPerMtok,
        prices.outputAtomicPerMtok,
        prices.cachedInputAtomicPerMtok,
      ]),
    )
    .digest('hex');
}
export type BoundOperation = BuyerApiKeyOperation & { managed?: ManagedLimit };
export function managedPermission(
  operation: BuyerApiKeyOperation | undefined,
  limit: ManagedLimit | undefined,
): BoundOperation | undefined {
  if (!limit) return operation;
  if (!operation) return buyerKeyFail();
  const bounded = (value: string) =>
    BigInt(value) < BigInt(limit.maximum) ? value : limit.maximum;
  return {
    ...operation,
    left: () => bounded(operation.left()),
    managed: limit,
    ceiling: (configured) => operation.ceiling(bounded(configured)),
    reserve: (quote) => {
      if (
        quote.maxAtomic === '0' ||
        quote.sellerNodeId !== limit.seller ||
        BigInt(quote.maxAtomic) > BigInt(limit.maximum)
      )
        return buyerKeyFail();
      return operation.reserve({ ...quote, managedRequestId: limit.requestId });
    },
  };
}
export function checkManagedQuote(
  operation: BoundOperation | undefined,
  { offer }: SignedOfferV2,
) {
  const limit = operation?.managed;
  if (
    limit &&
    (offer.nodeId !== limit.seller ||
      offer.selection.modelId !== limit.model ||
      offer.network !== MAINNET ||
      offer.mint !== MAINNET_USDC ||
      offer.maxAtomic === '0' ||
      BigInt(offer.maxAtomic) > BigInt(limit.maximum) ||
      offer.prices.inputAtomicPerMtok !== limit.prices.inputAtomicPerMtok ||
      offer.prices.cachedInputAtomicPerMtok !==
        limit.prices.cachedInputAtomicPerMtok ||
      offer.prices.outputAtomicPerMtok !== limit.prices.outputAtomicPerMtok)
  )
    return buyerKeyFail();
}
