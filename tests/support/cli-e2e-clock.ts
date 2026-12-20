import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { CLI_E2E } from './cli-e2e-constants';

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
    ) {
      const next = Date.now() + offsetMs + ms;
      await Promise.all(renewals.map((renew) => renew(next)));
      offsetMs += ms;
      await writeFile(path + '.next', String(offsetMs));
      await rename(path + '.next', path);
      await delay(CLI_E2E.pollMs * 4);
    },
  };
}

export function cliE2eSendGate(skip = 0) {
  let arrive = () => {};
  let release = () => {};
  const arrived = new Promise<void>((resolve) => (arrive = resolve));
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
