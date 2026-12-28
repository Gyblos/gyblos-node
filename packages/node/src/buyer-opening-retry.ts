// Recovery is confined to OPEN. The caller closes over one payload, before any prompt is sent.
import { setTimeout as delay } from 'node:timers/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { BatchChannelError, batchError } from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  OPENING_STATUS,
  PaymentSessionError,
  SESSION_CODES,
  SESSION_STATES,
  type OpeningStatus,
  type SessionBuyer,
} from '@gyblos/protocol/payment-session';

import type { OpeningProgress } from './batch-buyer-types';
import {
  connectionLost,
  remoteBusy,
  sellerUnreached,
} from './buyer-paid-error';
import { OPENING_PROGRESS_PHASES } from './constants';
import { bounded, growingPause } from './operation';

type OpeningPhaseProgress = Omit<OpeningProgress, 'requestId'>;
type OpeningRecovery = NonNullable<SessionBuyer['openingRecovery']>;

export class UnsentSessionPreflightError extends BatchChannelError {}
export class ExpiredFundedQuoteError extends UnsentSessionPreflightError {}
export class UnopenedQuoteError extends UnsentSessionPreflightError {
  constructor(
    readonly nodeId: string,
    code:
      | typeof PAID_EXECUTION_CODES.EXPIRED
      | typeof SESSION_CODES.CLOSED = PAID_EXECUTION_CODES.EXPIRED,
  ) {
    super(code);
  }
}
export function rejectUnopenedQuote(nodeId: string) {
  return (error: unknown): never => {
    const ended =
      error instanceof PaymentSessionError && error.cause ? error.cause : error;
    if (batchError(ended).code === PAID_EXECUTION_CODES.EXPIRED)
      throw new UnopenedQuoteError(nodeId);
    throw error;
  };
}
export class ClosedChannelQuoteError extends UnopenedQuoteError {
  constructor(nodeId: string) {
    super(nodeId, SESSION_CODES.CLOSED);
  }
}

export class UnsentOpeningError extends BatchChannelError {
  constructor(
    code:
      | typeof SESSION_CODES.OPENING_ABSENT
      | typeof SESSION_CODES.OPENING_PENDING
      | typeof SESSION_CODES.OPENING_RETURNED
      | typeof SESSION_CODES.FEE_PAYER_RENT,
    readonly proven = true,
  ) {
    super(code);
  }
}
function refusedForFunds<T>(send: () => Promise<T>): () => Promise<T> {
  return async () => {
    try {
      return await send();
    } catch (error) {
      const { code } = batchError(error);
      if (code === SESSION_CODES.FEE_PAYER_RENT)
        throw new UnsentOpeningError(code, false);
      throw error;
    }
  };
}
function handOver<T>(
  send: () => Promise<T>,
  signal: AbortSignal,
): () => Promise<T> {
  return async () => {
    const pause = growingPause(
      BATCH_SESSION_DEFAULTS.busyResendMs,
      BATCH_SESSION_DEFAULTS.busyResendMaxMs,
      signal,
    );
    for (;;)
      try {
        return await send();
      } catch (error) {
        if (!remoteBusy(error) && !connectionLost(error)) throw error;
        await pause();
      }
  };
}
export function openingSink(
  sink: ((progress: OpeningProgress) => void) | undefined,
  requestId: string,
) {
  return (
    sink &&
    ((progress: OpeningPhaseProgress) => sink({ ...progress, requestId }))
  );
}
export function openingProgress(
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
    const handed = knownOpen ? open : handOver(open, signal);
    const send = awaitingFirstCharge ? () => progress.during(handed) : handed;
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
        if (knownOpen && (remoteBusy(error) || sellerUnreached(error)))
          throw error;
        if (knownOpen && batchError(error).code === SESSION_CODES.CLOSED)
          throw new UnsentSessionPreflightError(SESSION_CODES.CLOSED);
        signal.throwIfAborted();
      }
    }
    return { replay: open, evidence, knownOpen };
  });
  if (!first.replay) {
    if (first.confirm && evidence) {
      const status = await observeOpening(evidence, signal, progress);
      if (status === OPENING_STATUS.PRESENT) return first.value;
      throw (
        unsentOpening(status) ??
        new UnsentOpeningError(SESSION_CODES.OPENING_PENDING)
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
      if (
        error instanceof UnsentOpeningError ||
        remoteBusy(error) ||
        (first.knownOpen && sellerUnreached(error))
      )
        throw error;
    }
  }
  throw (
    unsentOpening(status) ??
    new UnsentOpeningError(SESSION_CODES.OPENING_PENDING)
  );
}
export async function recordOpened(buyer: SessionBuyer) {
  if (buyer.snapshot().cumulativeAtomic === '0')
    await buyer.openingRecovery?.landed();
}
const waitedOpenings = new WeakSet<OpeningRecovery>();
export async function observeOpening(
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
    if (status !== OPENING_STATUS.UNKNOWN || waitedOpenings.has(evidence))
      return status;
    progress.tick();
    await delay(waitMs, undefined, { signal: window }).catch(() => undefined);
    waitMs = Math.min(waitMs * 2, BATCH_SESSION_DEFAULTS.openingConfirmPollMs);
  }
  if (!signal.aborted) waitedOpenings.add(evidence);
  return OPENING_STATUS.UNKNOWN;
}
export async function observeResentOpening(
  evidence: OpeningRecovery,
  signal: AbortSignal,
  progress: ReturnType<typeof openingProgress>,
  resend: (enough: AbortSignal) => Promise<unknown>,
) {
  const enough = new AbortController();
  const handing = handOver(
    () => resend(enough.signal),
    AbortSignal.any([signal, enough.signal]),
  );
  const sending = waitedOpenings.has(evidence)
    ? undefined
    : progress.during(handing).catch(() => undefined);
  const status = await observeOpening(evidence, signal, progress);
  if (sending && status === OPENING_STATUS.PRESENT)
    await Promise.race([
      sending,
      delay(BATCH_SESSION_DEFAULTS.openingProbeMs, undefined, {
        signal: AbortSignal.any([signal, enough.signal]),
      }).catch(() => undefined),
    ]);
  enough.abort();
  await sending;
}
function unsentOpening(status: OpeningStatus) {
  if (status === OPENING_STATUS.ABSENT)
    return new UnsentOpeningError(SESSION_CODES.OPENING_ABSENT);
  if (status === OPENING_STATUS.FEE_PAYER_RENT)
    return new UnsentOpeningError(SESSION_CODES.FEE_PAYER_RENT);
  return undefined;
}
