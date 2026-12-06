// Resolves the previous OPEN before considering renewal or closing an expired channel.
import type { BatchStoredSession } from '@gyblos/payments-upto/batch-session';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import {
  OPENING_STATUS,
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
} from '@gyblos/protocol/payment-session';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import { UnsentSellerChoiceError } from './buyer-channel-prepare';
import { UnsentOpeningError } from './buyer-opening-retry';
import { bounded } from './buyer-operation';
import type { Current, State } from './buyer-session';
import { OPENING_STATES } from './constants';
import { type OpeningGrantView } from './desktop-opening';

export async function checkPinnedChannel<Remote extends BatchDestination>(
  options: State<Remote>['options'],
  stored: BatchStoredSession | undefined,
  quote: SignedOfferV2 | undefined,
) {
  const pin =
    (await options.resolveFundedChannel?.()) ?? options.policy.fundedChannelId;
  const grant = quote ? await options.openingGrant?.() : undefined;
  checkFundedChannel(pin, stored, quote, grant, options.policy.fundedChannelId);
}

export function checkFundedChannel(
  id: string | undefined,
  stored: BatchStoredSession | undefined,
  quote: SignedOfferV2 | undefined,
  grant?: OpeningGrantView,
  grantPin?: string,
) {
  if (!id) return;
  const channelId = stored?.snapshot.channelId;
  if (
    channelId === id &&
    stored &&
    !stored.notCreated &&
    !stored.openingReturned
  )
    return;
  if (
    grant?.grant &&
    grant.grant.previousChannelId === (grantPin ?? id) &&
    stored &&
    stored.terms.sellerNodeId === grant.grant.sellerNodeId &&
    (channelId === id ||
      (grant.state === OPENING_STATES.OPENING &&
        (!!channelId || stored.snapshot.state === SESSION_STATES.OPENING)) ||
      (grant.state === OPENING_STATES.USED && grant.channelId === channelId))
  )
    return;
  if (quote)
    throw new UnsentSellerChoiceError(
      SESSION_CODES.REPLACEMENT_REQUIRED,
      quote.offer.nodeId,
    );
  return sessionFail(SESSION_CODES.REPLACEMENT_REQUIRED);
}
export async function disconnectChannel<Remote extends BatchDestination>(
  opened: Current<Remote>,
) {
  await opened.host.disconnect();
  await opened.host.settled();
  await opened.financial.dispose();
}

export async function disposeAbsent<Remote extends BatchDestination>(
  state: State<Remote>,
  opened: Current<Remote>,
) {
  try {
    await disconnectChannel(opened);
    state.current = undefined;
  } catch {
    // Keep the owner on cleanup failure; the durable absence proof remains authoritative.
    throw new UnsentOpeningError(SESSION_CODES.OPENING_ABSENT);
  }
}
export async function checkPreviousOpening<Remote extends BatchDestination>(
  state: State<Remote>,
  opened: Current<Remote>,
  signal: AbortSignal,
) {
  if (opened.financial.openingRecovery?.pending()) {
    // Check the original deposit even after expiry, before attempting CLOSE on a nonexistent channel.
    const recovery = opened.financial.openingRecovery;
    const status = await bounded(recovery.status(signal), signal).catch(
      () => OPENING_STATUS.UNKNOWN,
    );
    if (status === OPENING_STATUS.ABSENT) {
      await disposeAbsent(state, opened);
      throw new UnsentOpeningError(SESSION_CODES.OPENING_ABSENT);
    }
    if (status !== OPENING_STATUS.PRESENT) {
      const settled = await opened.host
        .reconcile(signal)
        .catch(() => undefined);
      if (
        settled &&
        settled.chargedAtomic === '0' &&
        settled.refundedAtomic === opened.terms.depositAtomic
      ) {
        await disposeAbsent(state, opened);
        throw new UnsentOpeningError(SESSION_CODES.OPENING_RETURNED);
      }
      throw new UnsentOpeningError(SESSION_CODES.OPENING_PENDING);
    }
    return true;
  }
  return false;
}
