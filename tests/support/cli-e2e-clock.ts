import { readFileSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { BUYER_AUTH_LIMITS } from '@gyblos/protocol/buyer-auth';

import { CLI_E2E } from './cli-e2e-constants';

const LIVE_STEP_MS = BUYER_AUTH_LIMITS.accessMs / 3;

export function cliE2eNow(path: string) {
  const real = Date.now.bind(Date);
  return () => {
    const offset = Number(readFileSync(path, 'utf8'));
    if (!Number.isSafeInteger(offset))
      throw new Error('Invalid CLI clock offset.');
    return real() + offset;
  };
}

export async function cliE2eClock(directory: string) {
  const path = join(directory, 'clock');
  await writeFile(path, '0');
  let offsetMs = 0;
  return {
    path,
    now: () => Date.now() + offsetMs,
    async advance(
      ms: number,
      renewals: readonly ((now: number) => Promise<void>)[],
      activeBuyer = false,
    ) {
      const target = offsetMs + ms;
      do {
        const next = activeBuyer
          ? Math.min(target, offsetMs + LIVE_STEP_MS)
          : target;
        const issuedAt = Date.now() + (activeBuyer ? offsetMs : next);
        for (const renew of renewals) await renew(issuedAt);
        await writeFile(path + '.next', String(next));
        await rename(path + '.next', path);
        offsetMs = next;
      } while (offsetMs < target);
      await delay(CLI_E2E.pollMs * 4);
    },
  };
}

export function cliE2eSendSignal() {
  let arrive = () => {};
  const arrived = new Promise<void>((resolve, reject) => {
    const limit = setTimeout(
      () =>
        reject(
          new Error(
            'Timed out waiting: the buyer or the seller sends a transaction',
          ),
        ),
      CLI_E2E.stepMs,
    );
    arrive = () => {
      clearTimeout(limit);
      resolve();
    };
  });
  arrived.catch(() => undefined);
  return { arrive, arrived };
}

export function cliE2eSendGate(skip = 0) {
  const { arrive, arrived } = cliE2eSendSignal();
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let open = false;
  let passed = 0;
  return {
    hook: async () => {
      if (open || passed++ < skip) return;
      arrive();
      await released;
    },
    arrived,
    release() {
      open = true;
      release();
    },
  };
}
