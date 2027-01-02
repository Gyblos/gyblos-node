import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';

export async function steady<T>(
  read: () => Promise<T>,
  everyMs: number,
  limitMs: number,
) {
  const limit = performance.now() + limitMs;
  let last = await read();
  while (performance.now() < limit) {
    await delay(everyMs);
    const next = await read();
    if (isDeepStrictEqual(next, last)) return next;
    last = next;
  }
  return last;
}
