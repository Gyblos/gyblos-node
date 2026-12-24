import { NO_SPENDING_CAP_ATOMIC } from '@gyblos/config/batch-session';
import { endedChannel, returningSeller } from '@gyblos/node/buyer-pool-return';
import {
  opensNoChannel,
  replacementNeedsConsent,
  type BuyerSessionPolicy,
} from '@gyblos/node/session-policy';
import type {
  BatchPoolEntry,
  BatchStoredSession,
} from '@gyblos/payments-upto/batch-session';
import type { PaidChannelBlocker } from '@gyblos/protocol/buyer-api';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

export interface ClosedSelection {
  picker?: boolean;
  replacementAuthorized?: boolean;
  replacementConfirmed?: boolean;
  endedChannel?(channelId: string): boolean;
  renewalPolicy?: Pick<
    BuyerSessionPolicy,
    | 'depositAtomic'
    | 'renewalBudgetAtomic'
    | 'automaticChannels'
    | 'whenExhausted'
  >;
}
export function unavailable(blocker: PaidChannelBlocker | null) {
  return { blocker, channelRemainingAtomic: null };
}
export function closedWithoutProof(
  stored: BatchStoredSession,
  row: BatchPoolEntry | undefined,
  now: number,
) {
  return endedChannel(row, now) || (stored.settled && row?.legacy) === true;
}
export function closedChannel(
  stored: BatchStoredSession,
  matching: BatchPoolEntry | undefined,
  selection: ClosedSelection,
  now: number,
) {
  const policy = selection.renewalPolicy;
  const refused = () => {
    if (stored.snapshot.state !== SESSION_STATES.OPEN)
      return unavailable(SESSION_CODES.CLOSED);
    return unavailable(
      now >= stored.terms.expiresAt
        ? SESSION_CODES.EXPIRED
        : SESSION_CODES.REPLACEMENT_REQUIRED,
    );
  };
  if (!stored.archivedProof && !closedWithoutProof(stored, matching, now))
    return stored.settled
      ? refused()
      : unavailable(SESSION_CODES.STATUS_UNKNOWN);
  if (!policy || opensNoChannel(policy) || !returningSeller(matching, now))
    return refused();
  if (
    stored.snapshot.cumulativeAtomic !== '0' &&
    !stored.requestLimitReached &&
    !selection.endedChannel?.(stored.snapshot.channelId) &&
    !(selection.replacementAuthorized ?? selection.picker) &&
    !replacementNeedsConsent(policy) &&
    (policy.renewalBudgetAtomic === undefined ||
      policy.renewalBudgetAtomic === NO_SPENDING_CAP_ATOMIC)
  )
    return refused();
  return unavailable(
    replacementNeedsConsent(policy) && !selection.replacementConfirmed
      ? SESSION_CODES.REPLACEMENT_REQUIRED
      : null,
  );
}
