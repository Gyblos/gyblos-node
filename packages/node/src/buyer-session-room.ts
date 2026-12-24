import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import {
  SESSION_STATES,
  type PaymentSessionTerms,
  type SessionSnapshot,
} from '@gyblos/protocol/payment-session';

export function shorterFits(
  terms: PaymentSessionTerms,
  snapshot: SessionSnapshot,
  { offer }: SignedOfferV2,
  now: number,
) {
  return (
    offer.maxTokens > BATCH_CHANNEL.standardOutputTokens &&
    snapshot.state === SESSION_STATES.OPEN &&
    now < terms.expiresAt &&
    !canUseCurrent(terms, snapshot, offer.maxAtomic, now)
  );
}

export function canUseCurrent(
  terms: PaymentSessionTerms,
  snapshot: SessionSnapshot,
  maximum: string,
  now: number,
) {
  if (now >= terms.expiresAt) return false;
  if (!snapshot.channelId) return true;
  return (
    snapshot.state === SESSION_STATES.OPEN &&
    BigInt(snapshot.cumulativeAtomic) +
      BigInt(snapshot.reservedAtomic) +
      BigInt(maximum) <=
      BigInt(terms.depositAtomic)
  );
}
