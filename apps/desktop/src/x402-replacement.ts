import { sellerLabel } from '@gyblos/node/catalog-model';
import { sellerFingerprint } from '@gyblos/node/catalog-reader';

import type { DesktopSellerChoice } from './x402-http';

export function replacementConfirmation(input: Record<string, unknown>) {
  if (input.replacementConfirmed === undefined) return false;
  if (
    input.replacementConfirmed !== true ||
    (input.auto !== true && typeof input.offerId !== 'string')
  )
    throw new Error('Invalid replacement confirmation');
  return true;
}
export function selectedSeller(selected: DesktopSellerChoice | undefined) {
  return typeof selected === 'object'
    ? sellerLabel(sellerFingerprint(selected.nodeId))
    : undefined;
}
export function channelContinued(
  approval:
    | { continuation?: { depositAtomic: string; sellerNodeId: string } }
    | undefined,
) {
  const continuation = approval?.continuation;
  return continuation
    ? {
        continued: {
          depositAtomic: continuation.depositAtomic,
          seller: sellerLabel(sellerFingerprint(continuation.sellerNodeId)),
        },
      }
    : {};
}
