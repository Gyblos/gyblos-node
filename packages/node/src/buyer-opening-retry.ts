// Recovery is confined to OPEN. The caller closes over one payload, before any prompt is sent.
import { setTimeout as delay } from 'node:timers/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { BatchChannelError, batchError } from '@gyblos/protocol/batch-channel';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  OPENING_STATUS,
  SESSION_CODES,
  SESSION_STATES,
  type OpeningStatus,
  type SessionBuyer,
} from '@gyblos/protocol/payment-session';

import type { OpeningProgress } from './batch-buyer-types';
import { OPENING_PROGRESS_PHASES } from './constants';
import { bounded } from './operation';

type OpeningPhaseProgress = Omit<OpeningProgress, 'requestId'>;
type OpeningRecovery = NonNullable<SessionBuyer['openingRecovery']>;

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
    const knownOpen = buyer.snapshot().state === SESSION_STATES.OPEN;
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
        ) {
          await evidence.refused().catch(() => undefined);
          throw error;
        }
        if (knownOpen && batchError(error).code === SESSION_CODES.CLOSED)
          throw new UnsentSessionPreflightError(SESSION_CODES.CLOSED);
        signal.throwIfAborted();
      }
    }
    return { replay: open, evidence };
  });
  if (!first.replay) {
    if (first.confirm && evidence) {
      const status = await observeOpening(evidence, signal, progress);
      if (status === OPENING_STATUS.PRESENT) return first.value;
      throw (
        unsentOpening(status) ??
        new UnsentOpeningError(SESSION_CODES.OPENING_PENDING, true)
      );
    }
    return first.value;
  }
  const status = await observeOpening(first.evidence, signal, progress);
  if (status === OPENING_STATUS.PRESENT) {
    try {
      const verifying = AbortSignal.any([
        signal,
        AbortSignal.timeout(BATCH_SESSION_DEFAULTS.operationMs),
      ]);
      await bounded(verify(verifying), verifying);
      return await permit(first.replay);
    } catch (error) {
      if (error instanceof UnsentOpeningError) throw error;
    }
  }
  throw (
    unsentOpening(status) ??
    new UnsentOpeningError(SESSION_CODES.OPENING_PENDING)
  );
}
async function observeOpening(
  evidence: OpeningRecovery,
  signal: AbortSignal,
  progress: ReturnType<typeof openingProgress>,
): Promise<OpeningStatus> {
  const window = AbortSignal.any([
    signal,
    AbortSignal.timeout(BATCH_SESSION_DEFAULTS.maxOpeningConfirmMs),
  ]);
  let waitMs: number = BATCH_SESSION_DEFAULTS.openingConfirmFirstPollMs;
  while (!window.aborted) {
    const status = await bounded(evidence.status(window), window).catch(
      () => OPENING_STATUS.UNKNOWN,
    );
    if (status !== OPENING_STATUS.UNKNOWN) return status;
    progress.tick();
    await delay(waitMs, undefined, { signal: window }).catch(() => undefined);
    waitMs = Math.min(waitMs * 2, BATCH_SESSION_DEFAULTS.openingConfirmPollMs);
  }
  return OPENING_STATUS.UNKNOWN;
}
function unsentOpening(status: OpeningStatus) {
  if (status === OPENING_STATUS.ABSENT)
    return new UnsentOpeningError(SESSION_CODES.OPENING_ABSENT);
  if (status === OPENING_STATUS.FEE_PAYER_RENT)
    return new UnsentOpeningError(SESSION_CODES.FEE_PAYER_RENT);
  return undefined;
}

export interface SellerPreparation {
  requestId: string;
  outcome: Promise<{ failure?: unknown }>;
}

export async function preparedOutcome<T>(
  preparing: Map<string, SellerPreparation>,
  [id, requestId]: [string, string],
  run: (started: () => void) => Promise<T>,
): Promise<T> {
  let settle!: (outcome: { failure?: unknown }) => void;
  const outcome = new Promise<{ failure?: unknown }>((resolve) => {
    settle = resolve;
  });
  const preparation = { requestId, outcome };
  const finish = (result: { failure?: unknown }) => {
    if (preparing.get(id) === preparation) preparing.delete(id);
    settle(result);
  };
  try {
    const value = await run(() => preparing.set(id, preparation));
    finish({});
    return value;
  } catch (failure) {
    finish({ failure });
    throw failure;
  }
}

export async function waitForPreparation(
  { outcome }: SellerPreparation,
  quote: SignedOfferV2,
  options: {
    now: () => number;
    onOpeningProgress?: (progress: OpeningProgress) => void;
  },
  signal: AbortSignal,
) {
  const { requestId, expiresAt } = quote.offer;
  const progress = openingProgress((step) =>
    options.onOpeningProgress?.({ ...step, requestId }),
  );
  const ended = await progress.during(() => bounded(outcome, signal));
  if (options.now() < expiresAt) return;
  if ('failure' in ended) throw ended.failure;
  throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
}
