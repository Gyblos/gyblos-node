import type {
  BatchBuyerPool,
  BatchPoolEntry,
  BatchStoredSession,
} from '@gyblos/payments-upto/batch-session';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import {
  PaymentSessionError,
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import {
  UnsentChannelRequestError,
  UnsentSellerChoiceError,
} from './buyer-channel-prepare';
import type { BuyerSessionOptions } from './buyer-session';
import { opensNoChannel, replacementNeedsConsent } from './session-policy';

export function sellerChannel(
  stored: BatchStoredSession | undefined,
  nodeId: string,
) {
  const settledElsewhere =
    stored?.settled === true && stored.terms.sellerNodeId !== nodeId;
  return settledElsewhere ? undefined : stored;
}
export function legacyOwnChannel(
  stored: BatchStoredSession | undefined,
  nodeId: string,
) {
  return stored?.terms.sellerNodeId === nodeId ? stored : undefined;
}
export function returnableSeller(entry: BatchPoolEntry | undefined) {
  const stored = entry?.stored;
  return (
    entry !== undefined &&
    stored !== undefined &&
    !entry.legacy &&
    entry.requestId === null &&
    !entry.uncertain &&
    stored.snapshot.state === SESSION_STATES.CLOSED &&
    stored.archivedProof === true &&
    !stored.settledPartial &&
    !stored.pending &&
    !stored.recoverable &&
    stored.retiredSellerNodeIds === undefined
  );
}
export async function admitReturningSeller(
  options: Pick<BuyerSessionOptions<never>, 'policy' | 'replacementAllowed'>,
  quote: SignedOfferV2,
  managers: Map<string, { close(): Promise<void> }>,
) {
  if (opensNoChannel(options.policy)) return false;
  if (
    replacementNeedsConsent(options.policy) &&
    (await options.replacementAllowed?.(quote.offer.requestId)) !== true
  )
    throw new UnsentSellerChoiceError(
      SESSION_CODES.REPLACEMENT_REQUIRED,
      quote.offer.nodeId,
    );
  const cached = managers.get(quote.offer.nodeId);
  managers.delete(quote.offer.nodeId);
  await cached?.close();
  return true;
}
export async function admitRetiredLegacy(
  options: Pick<BuyerSessionOptions<never>, 'policy' | 'replacementAllowed'>,
  quote: SignedOfferV2,
  managers: Map<string, { close(): Promise<void> }>,
  pool: Pick<BatchBuyerPool, 'retiredLegacy'>,
) {
  if ((await pool.retiredLegacy(quote.offer.nodeId)) === undefined) return;
  if (!(await admitReturningSeller(options, quote, managers)))
    throw new UnsentChannelRequestError(
      quote.offer.nodeId,
      new PaymentSessionError(SESSION_CODES.CLOSED),
    );
}
