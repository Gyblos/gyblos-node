import { WITHDRAW_STEPS } from '@gyblos/node/buyer-withdraw';

import { RESPONSE_METRICS } from '../constants';
import { PaidSellerLimitError, x402Signature } from '../x402-model';
import {
  DESKTOP_RECOVERY,
  RECOVERY_CODES,
  type RecoveryCode,
} from './constants';
import { RecoveryPayerError } from './errors';
import type {
  RecoveryIntent,
  RecoveryIntents,
  recoveryIntentStore,
} from './intents';

type WithdrawStep = (typeof WITHDRAW_STEPS)[keyof typeof WITHDRAW_STEPS];
export interface RecoveryStep {
  step: WithdrawStep;
  retryAfterSeconds: number | null;
  signature: string | null;
}
const REQUESTED: readonly WithdrawStep[] = [
  WITHDRAW_STEPS.CLOSE_REQUESTED,
  WITHDRAW_STEPS.WAITING,
  WITHDRAW_STEPS.CLAIMABLE,
  WITHDRAW_STEPS.DISTRIBUTED,
];
function signatureOf(value: unknown) {
  return typeof value === 'string' && x402Signature(value) ? value : null;
}
export function parseRecoveryStep(value: unknown): RecoveryStep | null {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !('step' in value) ||
    !('retryAfterSeconds' in value)
  )
    return null;
  const step = Object.values(WITHDRAW_STEPS).find(
    (item) => item === value.step,
  );
  const retry = value.retryAfterSeconds;
  if (
    !step ||
    (retry !== null &&
      (typeof retry !== 'number' || !Number.isSafeInteger(retry) || retry < 0))
  )
    return null;
  const settlement = 'settlement' in value ? value.settlement : null;
  const settled =
    settlement && typeof settlement === 'object' && 'transaction' in settlement
      ? signatureOf(settlement.transaction)
      : null;
  return {
    step,
    retryAfterSeconds: retry,
    signature:
      settled ?? signatureOf('transaction' in value ? value.transaction : null),
  };
}
function later(now: number, seconds: number) {
  return now + seconds * RESPONSE_METRICS.MS_PER_SECOND;
}
function nextIntent(
  intent: RecoveryIntent,
  result: RecoveryStep,
  now: number,
): RecoveryIntent {
  const signature = result.signature ?? intent.signature;
  const base = {
    startedAt: intent.startedAt,
    ...(signature !== undefined && { signature }),
    ...((intent.requested || REQUESTED.includes(result.step)) && {
      requested: true as const,
    }),
  };
  if (result.step === WITHDRAW_STEPS.NOTHING) return { ...base, done: true };
  if (
    result.step === WITHDRAW_STEPS.DISTRIBUTED &&
    result.retryAfterSeconds === null
  )
    return { ...base, done: true };
  return {
    ...base,
    readyAt: later(
      now,
      result.retryAfterSeconds ?? DESKTOP_RECOVERY.RETRY_SECONDS,
    ),
  };
}
function stepFailure(error: unknown) {
  if (error instanceof PaidSellerLimitError) return RECOVERY_CODES.BUSY;
  if (error instanceof RecoveryPayerError) return RECOVERY_CODES.PAYER_MISSING;
  return RECOVERY_CODES.STEP_FAILED;
}
interface RunnerPorts {
  intents: ReturnType<typeof recoveryIntentStore>;
  step(channelId: string, payer: string): Promise<unknown>;
  now(): number;
  schedule(at: number, channelId: string): void;
  cancel(channelId: string): void;
  report(code: RecoveryCode): void;
}
function retries(ports: RunnerPorts) {
  const failures = new Map<string, number>();
  function backoff(channelId: string) {
    const count = (failures.get(channelId) ?? 0) + 1;
    failures.set(channelId, count);
    ports.schedule(
      later(
        ports.now(),
        Math.min(
          DESKTOP_RECOVERY.MAX_RETRY_SECONDS,
          DESKTOP_RECOVERY.RETRY_SECONDS * 2 ** (count - 1),
        ),
      ),
      channelId,
    );
  }
  async function failed(
    channelId: string,
    held: RecoveryIntent | undefined,
    error: unknown,
  ) {
    const code = stepFailure(error);
    ports.report(code);
    if (code === RECOVERY_CODES.STEP_FAILED) return backoff(channelId);
    if (!held) return ports.intents.update(channelId, null);
    ports.schedule(
      later(ports.now(), DESKTOP_RECOVERY.RETRY_SECONDS),
      channelId,
    );
  }
  return {
    backoff,
    failed,
    clear: (channelId: string) => failures.delete(channelId),
  };
}
export function recoveryRunner(ports: RunnerPorts) {
  let running = false;
  const { backoff, failed, clear } = retries(ports);
  async function attempt(channelId: string, payer: string, timed: boolean) {
    const stored = (await ports.intents.read())[channelId];
    if (stored?.done || (timed && (!stored || stored.halted))) return;
    const { halted: _halted, ...held } = stored ?? {};
    const intent = stored ? { ...held, startedAt: stored.startedAt } : null;
    const current = intent ?? { startedAt: ports.now() };
    await ports.intents.update(channelId, current);
    let value: unknown;
    try {
      value = await ports.step(channelId, payer);
    } catch (error) {
      return failed(channelId, intent ?? undefined, error);
    }
    clear(channelId);
    const result = parseRecoveryStep(value);
    if (result?.step === WITHDRAW_STEPS.REFUSED) {
      ports.report(RECOVERY_CODES.REFUSED);
      ports.cancel(channelId);
      return ports.intents.update(
        channelId,
        intent && { ...intent, halted: true },
      );
    }
    if (!result) {
      ports.report(
        value === null ? RECOVERY_CODES.NO_RESULT : RECOVERY_CODES.UNREADABLE,
      );
      ports.cancel(channelId);
      return ports.intents.update(channelId, {
        ...current,
        readyAt: later(ports.now(), DESKTOP_RECOVERY.RETRY_SECONDS),
        halted: true,
      });
    }
    const next = nextIntent(current, result, ports.now());
    const failedStep = result.step === WITHDRAW_STEPS.FAILED;
    await ports.intents.update(
      channelId,
      failedStep ? { ...next, halted: true } : next,
    );
    if (failedStep) ports.report(RECOVERY_CODES.WITHDRAW_FAILED);
    if (failedStep || next.done) ports.cancel(channelId);
    else if (next.readyAt !== undefined)
      ports.schedule(next.readyAt, channelId);
  }
  return {
    async run(channelId: string, payer: string, timed = false) {
      if (running) return false;
      running = true;
      try {
        await attempt(channelId, payer, timed);
      } catch {
        ports.report(RECOVERY_CODES.STATE_FAILED);
        backoff(channelId);
      } finally {
        running = false;
      }
      return true;
    },
    resume(intents: RecoveryIntents, live: ReadonlySet<string>) {
      for (const [channelId, intent] of Object.entries(intents))
        if (!intent.done && !intent.halted && live.has(channelId))
          ports.schedule(intent.readyAt ?? ports.now(), channelId);
    },
  };
}
