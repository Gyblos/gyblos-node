// Resolves the previous OPEN before considering renewal or closing an expired channel.
import type { BatchStoredSession } from '@gyblos/payments-upto/batch-session';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  OPENING_STATUS,
  returnsDeposit,
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
} from '@gyblos/protocol/payment-session';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import { UnsentSellerChoiceError } from './buyer-channel-prepare';
import {
  ExpiredFundedQuoteError,
  observeOpening,
  openingProgress,
  openingSink,
  UnsentOpeningError,
  UnsentSessionPreflightError,
} from './buyer-opening-retry';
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
export async function reconcileOpened<Remote extends BatchDestination>(
  { host, financial: { topUp } }: Current<Remote>,
  signal: AbortSignal,
) {
  const recharge =
    topUp?.pending() && !topUp.landed()
      ? bounded(topUp.settle(false, signal), signal).catch(() => undefined)
      : undefined;
  try {
    return await host.reconcile(signal);
  } finally {
    await recharge;
  }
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
async function releaseHeld<Remote extends BatchDestination>(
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
  if (
    status !== OPENING_STATUS.ABSENT &&
    status !== OPENING_STATUS.FEE_PAYER_RENT
  )
    return false;
  return disposeAbsent(state, opened).then(
    () => true,
    () => false,
  );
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
    if (
      status === OPENING_STATUS.ABSENT ||
      status === OPENING_STATUS.FEE_PAYER_RENT
    ) {
      await disposeAbsent(state, opened);
      throw new UnsentOpeningError(
        status === OPENING_STATUS.FEE_PAYER_RENT
          ? SESSION_CODES.FEE_PAYER_RENT
          : SESSION_CODES.OPENING_ABSENT,
      );
    }
    if (status !== OPENING_STATUS.PRESENT) {
      const settled = await opened.host
        .reconcile(signal)
        .catch(() => undefined);
      if (settled && returnsDeposit(settled, opened.terms.depositAtomic)) {
        await disposeAbsent(state, opened);
        throw new UnsentOpeningError(SESSION_CODES.OPENING_RETURNED);
      }
      throw new UnsentOpeningError(SESSION_CODES.OPENING_PENDING);
    }
    return true;
  }
  return false;
}
async function waitPreviousOpening<Remote extends BatchDestination>(
  state: State<Remote>,
  opened: Current<Remote>,
  { offer }: SignedOfferV2,
  signal: AbortSignal,
) {
  const { now, onOpeningProgress } = state.options;
  const recovery = opened.financial.openingRecovery;
  if (!recovery?.pending() || now() >= opened.terms.expiresAt) return false;
  try {
    return await checkPreviousOpening(state, opened, signal);
  } catch (error) {
    if (
      !(error instanceof UnsentOpeningError) ||
      error.code !== SESSION_CODES.OPENING_PENDING
    )
      throw error;
    if (opened.financial.snapshot().state === SESSION_STATES.CLOSED)
      throw new UnsentSessionPreflightError(SESSION_CODES.CLOSED);
  }
  const progress = openingProgress(
    openingSink(onOpeningProgress, offer.requestId),
  );
  await observeOpening(recovery, signal, progress);
  signal.throwIfAborted();
  return checkPreviousOpening(state, opened, signal);
}
export async function waitBeforeQuestion<Remote extends BatchDestination>(
  state: State<Remote>,
  opened: Current<Remote>,
  quote: SignedOfferV2,
  signal: AbortSignal,
) {
  const { now, unsentRelease } = state.options;
  const { requestId, expiresAt } = quote.offer;
  try {
    const landed = await waitPreviousOpening(state, opened, quote, signal);
    if (landed && now() >= expiresAt)
      throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
  } catch (error) {
    await unsentRelease?.(requestId)?.().catch(() => undefined);
    throw error;
  }
}
async function recordLanded<Remote extends BatchDestination>(
  state: State<Remote>,
) {
  await (await state.current)?.financial.openingRecovery?.landed();
}
async function checkHeldOpening<Remote extends BatchDestination>(
  state: State<Remote>,
  signal: AbortSignal,
  requested: () => Promise<boolean>,
): Promise<boolean> {
  if (!state.current) return false;
  const opened = await bounded(state.current, signal);
  const landed = await checkPreviousOpening(state, opened, signal).catch(
    (error: unknown) => {
      if (!(error instanceof UnsentOpeningError)) throw error;
      return false;
    },
  );
  if (landed && !(await bounded(requested(), signal)))
    await recordLanded(state);
  return true;
}
export function heldOpeningPorts<Remote extends BatchDestination>(
  state: State<Remote>,
  open: (signal: AbortSignal) => Promise<Current<Remote>>,
) {
  return {
    recordLanded: () => recordLanded(state),
    closedByOwner: async (signal: AbortSignal) =>
      (await open(signal)).financial.closedByOwner?.(),
    awaitClose: async (signal: AbortSignal) =>
      (await open(signal)).host.awaitClose(signal),
    finishClose: async (signal: AbortSignal) =>
      (await open(signal)).host.finishClose(signal),
    waitOpening: async (quote: SignedOfferV2, signal: AbortSignal) =>
      waitPreviousOpening(state, await open(signal), quote, signal),
    checkHeldOpening: (
      signal: AbortSignal,
      requested: () => Promise<boolean>,
    ) => checkHeldOpening(state, signal, requested),
    releaseHeldOpening: (signal: AbortSignal) => releaseHeld(state, signal),
    releaseConnection: () =>
      void state.current?.then(
        ({ host }) => host.releaseConnection(),
        () => undefined,
      ),
  };
}
