import type { KnownSeller } from '@gyblos/core/seller-selection';

import type { IndexListing } from './confirmed-listing';
import type { FreeWinner } from './free-execution';

function indexListings(
  sellers: readonly Pick<KnownSeller, 'catalog'>[],
  nodeId: string,
  modelId: string,
): IndexListing[] {
  const ofNode = sellers.filter(({ catalog }) => catalog.nodeId === nodeId);
  const newest = Math.max(-1, ...ofNode.map(({ catalog }) => catalog.sequence));
  return ofNode.flatMap(({ catalog }) =>
    catalog.sequence !== newest
      ? []
      : catalog.models
          .filter((model) => model.modelId === modelId)
          .map((model) => ({
            owner: catalog.owner,
            nodeId: catalog.nodeId,
            modelId: model.modelId,
            variant: model.variant,
            quantization: model.quantization,
            contextTokens: model.contextTokens,
            inputAtomicPerMtok: model.pricing.inputAtomicPerMtok,
            outputAtomicPerMtok: model.pricing.outputAtomicPerMtok,
          })),
  );
}

export function indexCapture() {
  const sellers: KnownSeller[] = [];
  let partial = true;
  return {
    verified: (seller: KnownSeller) => {
      sellers.push(seller);
    },
    indexRead: (complete: boolean) => {
      partial = !complete;
    },
    winner: (
      won: { candidate: { nodeId: string }; quote: FreeWinner['quote'] },
      seller: FreeWinner['seller'],
    ): FreeWinner => ({
      nodeId: won.candidate.nodeId,
      quote: won.quote,
      ...(seller ? { seller } : {}),
      listed: indexListings(
        sellers,
        won.candidate.nodeId,
        won.quote.offer.selection.modelId,
      ),
      indexPartial: partial,
    }),
  };
}
