import type {
  BatchBuyerPool,
  BatchPoolEntry,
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

export function returnableSeller(entry: BatchPoolEntry | undefined) {
  const stored = entry?.stored;
  return (
    entry !== undefined &&
    stored !== undefined &&
    entry.requestId === null &&
    !entry.uncertain &&
    stored.snapshot.state === SESSION_STATES.CLOSED &&
    stored.archivedProof === true &&
    !stored.pending &&
    !stored.recoverable &&
    stored.retiredSellerNodeIds === undefined
  );
}
export function endedChannel(entry: BatchPoolEntry | undefined, now: number) {
  const stored = entry?.stored;
  if (
    !entry ||
    !stored?.snapshot.channelId ||
    entry.legacy ||
    entry.requestId !== null ||
    entry.uncertain ||
    stored.notCreated ||
    stored.retiredSellerNodeIds !== undefined
  )
    return false;
  const { state, reservedAtomic } = stored.snapshot;
  return (
    stored.settling === true ||
    (!stored.pending &&
      !stored.recoverable &&
      !stored.openingPending &&
      reservedAtomic === '0' &&
      (state === SESSION_STATES.CLOSING ||
        (state === SESSION_STATES.OPEN &&
          (now >= entry.terms.expiresAt ||
            stored.requestLimitReached === true))))
  );
}
export function returningSeller(
  entry: BatchPoolEntry | undefined,
  now: number,
) {
  return returnableSeller(entry) || endedChannel(entry, now);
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
  await closeCached(managers, quote.offer.nodeId);
  return true;
}
export async function closeCached(
  managers: Map<string, { close(): Promise<void> }>,
  nodeId: string,
) {
  const cached = managers.get(nodeId);
  managers.delete(nodeId);
  await cached?.close();
}
export async function admitRetiredLegacy(
  options: Parameters<typeof admitReturningSeller>[0],
  quote: SignedOfferV2,
  managers: Parameters<typeof admitReturningSeller>[2],
  pool: Pick<BatchBuyerPool, 'retiredLegacy'>,
) {
  if ((await pool.retiredLegacy(quote.offer.nodeId)) === undefined) return;
  if (await admitReturningSeller(options, quote, managers)) return;
  throw new UnsentChannelRequestError(
    quote.offer.nodeId,
    new PaymentSessionError(SESSION_CODES.CLOSED),
  );
}
