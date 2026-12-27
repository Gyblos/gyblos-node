import { setImmediate } from 'node:timers/promises';

import { TURN_MS } from './constants';

export async function inTurns<T>(steps: Iterator<unknown, T>): Promise<T> {
  let resumed = performance.now();
  let step = steps.next();
  while (!step.done) {
    if (performance.now() - resumed >= TURN_MS) {
      await setImmediate();
      resumed = performance.now();
    }
    step = steps.next();
  }
  return step.value;
}
