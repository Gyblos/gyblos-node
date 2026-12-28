import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  SESSION_STATES,
  type SessionSettlement,
} from '@gyblos/protocol/payment-session';

import type {
  BatchRecoveryOptions,
  BatchRecoveryResult,
} from './batch-recovery';
import { readBatchScanCheckpoint } from './batch-session-scan';
import type { BatchStore } from './batch-session-store';
import {
  settlementLanded,
  untilFinal,
} from './channel-reconcile-evidence-landed';
import type { batchSessionObserver } from './channel-reconcile-evidence-observer';
import { acceptClosedSettlement } from './channel-reconcile-settlement';
import {
  BATCH_BUYER_CHECKPOINTS,
  BUYER_OBSERVATION,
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

export async function scannedSettlement(
  input: BatchRecoveryOptions,
  store: BatchStore,
  observer: Pick<ReturnType<typeof batchSessionObserver>, 'settlement'>,
) {
  const { channelId, terms } = store.read();
  const read = () => readBatchScanCheckpoint(input.paths, terms, channelId);
  let before = (await read())?.closeBefore;
  for (let checks = 0; checks < BUYER_OBSERVATION.maxCloseChecks; checks++) {
    const known = await observer.settlement(channelId, input.signal);
    const after = (await read())?.closeBefore;
    if (known || !after || after === before) return known;
    before = after;
  }
  return undefined;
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
