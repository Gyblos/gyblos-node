import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import type { DesktopBuyerFailure } from './buyer-error';
import { sellerLabel } from './catalog/model';
import { sellerFingerprint } from './catalog/reader';
import type { ChannelSettings } from './channel-settings';
import { CHAT_FAILURE } from './constants';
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
