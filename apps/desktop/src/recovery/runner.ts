import { WITHDRAW_STEPS } from '@gyblos/node/buyer-withdraw';

import { x402Signature } from '../x402-model';
import { DESKTOP_RECOVERY } from './constants';
import type { RecoveryIntent, recoveryIntentStore } from './intents';

type WithdrawStep = (typeof WITHDRAW_STEPS)[keyof typeof WITHDRAW_STEPS];
export interface RecoveryStep {
  step: WithdrawStep;
  retryAfterSeconds: number | null;
  signature: string | null;
}
function signatureOf(value: unknown) {
  return typeof value === 'string' && x402Signature(value) ? value : null;
}
export function parseRecoveryStep(value: unknown): RecoveryStep | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const step = Object.values(WITHDRAW_STEPS).find((item) => item === row.step);
  const retry = row.retryAfterSeconds;
  if (
    !step ||
    (retry !== null &&
      (typeof retry !== 'number' || !Number.isSafeInteger(retry) || retry < 0))
  )
    return null;
  const settlement = row.settlement;
  const settled =
    settlement && typeof settlement === 'object' && 'transaction' in settlement
      ? signatureOf(settlement.transaction)
      : null;
  return {
    step,
    retryAfterSeconds: retry,
    signature: settled ?? signatureOf(row.transaction),
  };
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
  };
  if (result.step === WITHDRAW_STEPS.NOTHING) return { ...base, done: true };
  if (
    result.step === WITHDRAW_STEPS.DISTRIBUTED &&
    result.retryAfterSeconds === null
  )
    return { ...base, done: true };
  const seconds = result.retryAfterSeconds ?? DESKTOP_RECOVERY.RETRY_SECONDS;
  return {
    ...base,
    readyAt: now + seconds * DESKTOP_RECOVERY.MS_PER_SECOND,
  };
}
export function recoveryRunner(ports: {
  intents: ReturnType<typeof recoveryIntentStore>;
  step(channelId: string, payer: string): Promise<unknown>;
  now(): number;
  schedule(at: number, channelId: string): void;
}) {
  let running: Promise<unknown> | null = null;
  return {
    busy: () => running !== null,
    async run(channelId: string, payer: string) {
      if (running) return false;
      const work = (async () => {
        const held = (await ports.intents.read())[channelId];
        if (held?.done) return;
        const intent = held ?? { startedAt: ports.now() };
        await ports.intents.update(channelId, intent);
        const result = parseRecoveryStep(await ports.step(channelId, payer));
        if (!result || result.step === WITHDRAW_STEPS.REFUSED) return;
        const next = nextIntent(intent, result, ports.now());
        await ports.intents.update(channelId, next);
        if (next.readyAt !== undefined && result.step !== WITHDRAW_STEPS.FAILED)
          ports.schedule(next.readyAt, channelId);
      })();
      running = work;
      try {
        await work;
        return true;
      } finally {
        running = null;
      }
    },
  };
}
