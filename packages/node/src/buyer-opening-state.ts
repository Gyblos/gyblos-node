// Resolves the previous OPEN before considering renewal or closing an expired channel.
import type {
  BatchBuyerPool,
  BatchStoredSession,
} from '@gyblos/payments-upto/batch-session';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import {
  OPENING_STATUS,
  SESSION_CODES,
  sessionFail,
} from '@gyblos/protocol/payment-session';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import { UnsentSellerChoiceError } from './buyer-channel-prepare';
import { UnsentOpeningError } from './buyer-opening-retry';
import type { Current, State } from './buyer-session';
import { bounded } from './operation';

export function checkFundedChannel(
  stop: boolean,
  stored: BatchStoredSession | undefined,
  quote: SignedOfferV2 | undefined,
) {
  if (
    !stop ||
    (stored?.snapshot.channelId &&
      !stored.notCreated &&
      !stored.openingReturned)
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
export async function releaseHeld<Remote extends BatchDestination>(
  state: State<Remote>,
  signal: AbortSignal,
): Promise<boolean> {
  const opened = state.current
    ? await bounded(state.current, signal).catch(() => undefined)
    : undefined;
  const recovery = opened?.financial.openingRecovery;
  if (!opened || !recovery) return false;
  const status = await bounded(recovery.status(signal), signal).catch(
    () => OPENING_STATUS.UNKNOWN,
  );
  if (status !== OPENING_STATUS.ABSENT) return false;
  return disposeAbsent(state, opened).then(
    () => true,
    () => false,
  );
}
export function openingPorts(
  load: () => Promise<BatchBuyerPool>,
  managers: ReadonlyMap<
    string,
    { releaseHeldOpening(signal: AbortSignal): Promise<boolean> }
  >,
) {
  return {
    resolveOpening: (id: string, channelId: string) =>
      load().then((pool) => pool.resolve(id, undefined, channelId)),
    releaseHeldOpening: async (id: string, signal: AbortSignal) =>
      (await managers.get(id)?.releaseHeldOpening(signal)) === true,
  };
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
