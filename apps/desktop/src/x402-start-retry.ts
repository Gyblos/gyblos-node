import { setTimeout as delay } from 'node:timers/promises';

import { BuyerHomeInUse } from './buyer-error';
import type { X402Budget } from './x402-budget';
import type { X402Client } from './x402-client';
import { DESKTOP_X402 } from './x402/constants';

export type StartWaits = readonly number[];

interface Ports {
  service: { stop(): Promise<void> };
  client: X402Client;
  budget: X402Budget;
}
export interface Asks extends Ports {
  ask: <T>(start: () => Promise<T>) => Promise<T>;
}

async function pause(ms: number, idle: () => boolean) {
  const until = performance.now() + ms;
  for (let left = ms; left > 0 && idle(); left = until - performance.now())
    await delay(Math.min(left, DESKTOP_X402.START_POLL_MS));
}

export function patientStart(
  { service, client, budget }: Ports,
  idle: () => boolean,
  waits: StartWaits = DESKTOP_X402.START_WAITS_MS,
): Asks['ask'] {
  const wanted = () =>
    budget.summary().then(
      ({ blocked }) => !blocked && idle() && !client.policy(),
      () => false,
    );
  return async (start) => {
    for (const ms of waits) {
      try {
        return await start();
      } catch (error) {
        if (!(error instanceof BuyerHomeInUse) || !(await wanted()))
          throw error;
        await pause(ms, idle);
        await service.stop();
        if (!(await wanted())) throw error;
      }
    }
    return start();
  };
}
