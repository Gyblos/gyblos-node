import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import {
  SESSION_STATES,
  type PaymentSessionTerms,
  type SessionSnapshot,
} from '@gyblos/protocol/payment-session';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import type { Current, State } from './buyer-session';
import { channelDeposit } from './session-accounting';
import { replacementNeedsConsent } from './session-policy';

export async function replacementPermitted<Remote extends BatchDestination>(
  options: State<Remote>['options'],
  quote: SignedOfferV2,
) {
  return (
    !replacementNeedsConsent(options.policy) ||
    (await options.replacementAllowed?.(quote.offer.requestId)) === true
  );
}
export async function unauthorizedStage<Remote extends BatchDestination>(
  options: State<Remote>['options'],
  opened: Current<Remote>,
  quote: SignedOfferV2,
) {
  if (
    !replacementNeedsConsent(options.policy) ||
    opened.financial.snapshot().channelId ||
    opened.financial.openingRecovery?.pending()
  )
    return false;
  const stored = await options.inspect();
  return (
    stored?.priorSpentAtomic !== undefined &&
    !(await replacementPermitted(options, quote))
  );
}

export const spendableTerms = <Remote extends BatchDestination>({
  terms,
  financial,
}: Current<Remote>) => ({
  ...terms,
  depositAtomic: channelDeposit(terms, financial),
});

export function refundableDeposit<Remote extends BatchDestination>(
  { terms, financial }: Current<Remote>,
  retired: boolean,
) {
  const { state, cumulativeAtomic } = financial.snapshot();
  if (state === SESSION_STATES.CLOSED || retired) return 0n;
  const { topUp } = financial;
  const landed = topUp?.landed() ? topUp.pending()?.amountAtomic : undefined;
  return (
    BigInt(channelDeposit(terms, financial)) +
    BigInt(landed ?? '0') -
    BigInt(cumulativeAtomic)
  );
}

export function longerThanRemains(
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
