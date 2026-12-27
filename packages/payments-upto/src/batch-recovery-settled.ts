import { UPTO_CHANNEL_ACCOUNT } from 'x402-upto-metered';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  PaymentSessionError,
  SESSION_CODES,
  SESSION_STATES,
  type SessionSettlement,
} from '@gyblos/protocol/payment-session';

import type {
  BatchRecoveryOptions,
  BatchRecoveryResult,
} from './batch-recovery';
import type { BatchStore } from './batch-session-store';
import {
  settlementLanded,
  untilFinal,
} from './channel-reconcile-evidence-landed';
import type { batchSessionObserver } from './channel-reconcile-evidence-observer';
import {
  acceptClosedSettlement,
  checkClosedSettlement,
} from './channel-reconcile-settlement';
import {
  BATCH_BUYER_CHECKPOINTS,
  WITHDRAW_PHASES,
  WITHDRAW_STEPS,
} from './constants';
import { recoveryBoundary } from './errors';

export async function acceptRecoverySettlement(
  store: BatchStore,
  observed: SessionSettlement,
): Promise<BatchRecoveryResult> {
  const settlement = await recoveryBoundary(WITHDRAW_PHASES.POOL, () =>
    acceptClosedSettlement(store, observed, false),
  );
  return {
    channelId: settlement.channelId,
    step: WITHDRAW_STEPS.DISTRIBUTED,
    transaction: settlement.transaction,
    confirmed: true,
    retryAfterSeconds: null,
    settlement,
    failure: null,
    failurePhase: null,
  };
}

function provesClose(settled: SessionSettlement, store: BatchStore) {
  try {
    checkClosedSettlement(settled, store.read());
    return true;
  } catch {
    return false;
  }
}

export async function closeToAccept(
  store: BatchStore,
  observer: Pick<
    ReturnType<typeof batchSessionObserver>,
    'settlement' | 'bound'
  >,
  signal?: AbortSignal,
): Promise<SessionSettlement | undefined> {
  const { channelId } = store.read();
  const { DISTRIBUTED } = UPTO_CHANNEL_ACCOUNT.statuses;
  const settled = await observer.settlement(channelId, signal);
  if (!settled || provesClose(settled, store)) return settled;
  const status = await observer
    .bound(channelId, signal)
    .catch((error: unknown) => {
      if (
        error instanceof PaymentSessionError &&
        error.code === SESSION_CODES.UNVERIFIED
      )
        return DISTRIBUTED;
      throw error;
    });
  return status === DISTRIBUTED ? settled : undefined;
}

export async function landedRecovery(
  input: BatchRecoveryOptions,
  store: BatchStore,
  observer: Pick<ReturnType<typeof batchSessionObserver>, 'settlement'>,
): Promise<BatchRecoveryResult | undefined> {
  const { channelId, terms } = store.read();
  const landed = await recoveryBoundary(WITHDRAW_PHASES.OBSERVATION, () =>
    settlementLanded({ ...input, terms }, store.read(), input.signal),
  );
  if (!landed) return undefined;
  await recoveryBoundary(WITHDRAW_PHASES.POOL, () => {
    input.signal?.throwIfAborted();
    return store.update((state) => {
      state.state = SESSION_STATES.CLOSING;
      state.pending[BATCH_BUYER_CHECKPOINTS.CLOSE_SETTLED] = channelId;
    });
  });
  const settled =
    input.waitForFinal === false
      ? undefined
      : await recoveryBoundary(WITHDRAW_PHASES.OBSERVATION, () =>
          untilFinal(
            (window) =>
              observer.settlement(channelId, window).catch(() => undefined),
            input.signal,
          ),
        );
  if (settled) return acceptRecoverySettlement(store, settled);
  return {
    channelId,
    step: WITHDRAW_STEPS.WAITING,
    transaction: null,
    confirmed: false,
    retryAfterSeconds: BATCH_SESSION_DEFAULTS.settledRecheckSeconds,
    settlement: null,
    failure: null,
    failurePhase: null,
  };
}
