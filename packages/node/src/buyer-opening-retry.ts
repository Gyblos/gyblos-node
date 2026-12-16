// Recovery is confined to OPEN. The caller closes over one payload, before any prompt is sent.
import { setTimeout as delay } from 'node:timers/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { BatchChannelError, batchError } from '@gyblos/protocol/batch-channel';
import {
  OPENING_STATUS,
  SESSION_CODES,
  type OpeningStatus,
  type SessionBuyer,
} from '@gyblos/protocol/payment-session';

import type { OpeningProgress } from './batch-buyer-types';
import { OPENING_PROGRESS_PHASES } from './constants';
import { bounded } from './operation';

type OpeningPhaseProgress = Omit<OpeningProgress, 'requestId'>;

export class UnsentSessionPreflightError extends BatchChannelError {}
export class ExpiredFundedQuoteError extends UnsentSessionPreflightError {}

export class UnsentOpeningError extends BatchChannelError {
  constructor(
    code:
      | typeof SESSION_CODES.OPENING_ABSENT
      | typeof SESSION_CODES.OPENING_PENDING
      | typeof SESSION_CODES.OPENING_RETURNED
      | typeof SESSION_CODES.FEE_PAYER_RENT,
    readonly acknowledged = false,
  ) {
    super(code);
  }
  get canReleaseInference() {
    return (
      this.acknowledged ||
      this.code === SESSION_CODES.OPENING_ABSENT ||
      this.code === SESSION_CODES.FEE_PAYER_RENT
    );
  }
}
function refusedForFunds<T>(send: () => Promise<T>): () => Promise<T> {
  return async () => {
    try {
      return await send();
    } catch (error) {
      if (batchError(error).code === SESSION_CODES.FEE_PAYER_RENT)
        throw new UnsentOpeningError(SESSION_CODES.FEE_PAYER_RENT);
      throw error;
    }
  };
}
function openingProgress(
  onProgress?: (progress: OpeningPhaseProgress) => void,
) {
  const started = performance.now();
  let reported: number | undefined;
  const elapsed = () => Math.floor(performance.now() - started);
  const report = (elapsedMs: number) => {
    reported = elapsedMs;
    try {
      onProgress?.({ phase: OPENING_PROGRESS_PHASES.OPENING, elapsedMs });
    } catch {
      return;
    }
  };
  return {
    tick() {
      if (!onProgress) return;
      const elapsedMs = elapsed();
      if (
        reported === undefined ||
        elapsedMs - reported >= BATCH_SESSION_DEFAULTS.openingProgressMs
      )
        report(elapsedMs);
    },
    during<T>(send: () => Promise<T>): Promise<T> {
      if (!onProgress) return send();
      report(elapsed());
      const pending = send();
      const timer = setInterval(
        () => report(elapsed()),
        BATCH_SESSION_DEFAULTS.openingProgressMs,
      );
      return pending.finally(() => clearInterval(timer));
    },
  };
}
export async function recoverBuyerOpening<T>(
  buyer: SessionBuyer,
  prepare: () => Promise<() => Promise<T>>,
  verify: (signal: AbortSignal) => Promise<void>,
  signal: AbortSignal,
  permit: <R>(work: () => Promise<R>) => Promise<R> = (work) => work(),
  onProgress?: (progress: OpeningPhaseProgress) => void,
): Promise<T> {
  const evidence = buyer.openingRecovery;
  const progress = openingProgress(onProgress);
  const first = await permit(async () => {
    const awaitingFirstCharge = buyer.snapshot().cumulativeAtomic === '0';
    const open = refusedForFunds(await prepare());
    const send = awaitingFirstCharge ? () => progress.during(open) : open;
    if (!evidence) return { value: await send() };
    if (await evidence.claim()) {
      try {
        return { value: await send(), confirm: awaitingFirstCharge };
      } catch (error) {
        if (
          error instanceof UnsentOpeningError &&
          error.code === SESSION_CODES.FEE_PAYER_RENT
        )
          throw error;
        signal.throwIfAborted();
      }
    }
    return { replay: open, evidence };
  });
  if (!first.replay) {
    if (first.confirm && evidence) {
      const status = await observeOpening(evidence, signal, progress);
      if (status === OPENING_STATUS.PRESENT) return first.value;
      if (status === OPENING_STATUS.ABSENT)
        throw new UnsentOpeningError(SESSION_CODES.OPENING_ABSENT);
      throw new UnsentOpeningError(SESSION_CODES.OPENING_PENDING, true);
    }
    return first.value;
  }
  const recovery = AbortSignal.any([
    signal,
    AbortSignal.timeout(BATCH_SESSION_DEFAULTS.operationMs),
  ]);
  try {
    // Observe only the original transaction. A missing RPC response proves neither outcome.
    for (const wait of BATCH_SESSION_DEFAULTS.openingRecheckMs) {
      if (wait) await delay(wait, undefined, { signal: recovery });
      const status = await bounded(
        first.evidence.status(recovery),
        recovery,
      ).catch(() => OPENING_STATUS.UNKNOWN);
      recovery.throwIfAborted();
      if (status === OPENING_STATUS.ABSENT)
        throw new UnsentOpeningError(SESSION_CODES.OPENING_ABSENT);
      if (status === OPENING_STATUS.PRESENT) {
        await bounded(verify(recovery), recovery);
        return await permit(first.replay);
      }
      progress.tick();
    }
  } catch (error) {
    if (error instanceof UnsentOpeningError) throw error;
  }
  throw new UnsentOpeningError(SESSION_CODES.OPENING_PENDING);
}
async function observeOpening(
  evidence: NonNullable<SessionBuyer['openingRecovery']>,
  signal: AbortSignal,
  progress: ReturnType<typeof openingProgress>,
): Promise<OpeningStatus> {
  const confirmation = AbortSignal.any([
    signal,
    AbortSignal.timeout(BATCH_SESSION_DEFAULTS.maxOpeningConfirmMs),
  ]);
  while (!confirmation.aborted) {
    const status = await bounded(
      evidence.status(confirmation),
      confirmation,
    ).catch(() => OPENING_STATUS.UNKNOWN);
    if (status !== OPENING_STATUS.UNKNOWN) return status;
    progress.tick();
    await delay(BATCH_SESSION_DEFAULTS.openingConfirmPollMs, undefined, {
      signal: confirmation,
    }).catch(() => undefined);
  }
  return OPENING_STATUS.UNKNOWN;
}
