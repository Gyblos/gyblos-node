// Runtime capability checks keep existing session adapters usable without pretending they support blocks.
import {
  SESSION_STATES,
  type PaymentSessionTerms,
  type SessionBuyer,
  type SessionSeller,
} from '@gyblos/protocol/payment-session';
import type {
  SessionBlockBuyer,
  SessionBlockSeller,
} from '@gyblos/protocol/session-blocks';

export function isBlockBuyer(buyer: SessionBuyer): buyer is SessionBlockBuyer {
  return (
    'beginBlocks' in buyer &&
    typeof buyer.beginBlocks === 'function' &&
    'approveBlock' in buyer &&
    typeof buyer.approveBlock === 'function' &&
    'acknowledgeBlock' in buyer &&
    typeof buyer.acknowledgeBlock === 'function' &&
    'recoverBlockApproval' in buyer &&
    typeof buyer.recoverBlockApproval === 'function' &&
    'pendingBlockRequest' in buyer &&
    typeof buyer.pendingBlockRequest === 'function' &&
    'usesBlocks' in buyer &&
    typeof buyer.usesBlocks === 'function'
  );
}
export function isBlockSeller(
  seller: SessionSeller,
): seller is SessionBlockSeller {
  return (
    'reserveBlocks' in seller &&
    typeof seller.reserveBlocks === 'function' &&
    'checkpoint' in seller &&
    typeof seller.checkpoint === 'function' &&
    'acceptBlock' in seller &&
    typeof seller.acceptBlock === 'function' &&
    'releaseBlocks' in seller &&
    typeof seller.releaseBlocks === 'function' &&
    'resumeBlock' in seller &&
    typeof seller.resumeBlock === 'function'
  );
}

export function sellerBlockProfile(
  session: SessionSeller,
  terms: Readonly<PaymentSessionTerms>,
  now: () => number,
) {
  const width = isBlockSeller(session) ? session.blockWindow : undefined;
  if (!width || width <= 1) return {};
  return {
    blockWindow: width,
    fundedWindow(peer: string) {
      if (peer !== terms.buyerNodeId) return undefined;
      const snapshot = session.snapshot();
      if (
        !snapshot.channelId ||
        snapshot.state !== SESSION_STATES.OPEN ||
        snapshot.expiresAt <= now()
      )
        return undefined;
      return { channelId: snapshot.channelId, terms, width };
    },
  };
}
