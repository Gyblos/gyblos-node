import { setTimeout as delay } from 'node:timers/promises';

import { BuyerLoginRequired, BuyerSessionRequired } from './buyer-error';
import type { X402Budget } from './x402-budget';
import type { X402Client } from './x402-client';
import { DESKTOP_X402 } from './x402/constants';

export interface StartRetry {
  limitMs: number;
  waitMs: number;
}

export interface Asks {
  ask: <T>(start: () => Promise<T>) => Promise<T>;
}

const needsPerson = (error: unknown) =>
  error instanceof BuyerSessionRequired || error instanceof BuyerLoginRequired;

export function patientStart(
  client: X402Client,
  budget: X402Budget,
  idle: () => boolean,
  { limitMs, waitMs }: StartRetry = DESKTOP_X402.START_RETRY,
): Asks['ask'] {
  const wanted = () =>
    budget.summary().then(
      ({ blocked }) => !blocked && idle() && !client.policy(),
      () => false,
    );
  return async (start) => {
    const until = performance.now() + limitMs;
    for (;;) {
      try {
        return await start();
      } catch (error) {
        if (needsPerson(error) || performance.now() + waitMs > until)
          throw error;
        if (!(await wanted())) throw error;
        await delay(waitMs);
        if (!(await wanted())) throw error;
      }
    }
  };
}
