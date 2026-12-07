import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import type { Current, State } from './buyer-session';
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
