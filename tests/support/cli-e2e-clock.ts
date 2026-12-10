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
    async advance(ms: number) {
      offsetMs += ms;
      await writeFile(path + '.next', String(offsetMs));
      await rename(path + '.next', path);
      await delay(CLI_E2E.pollMs * 4);
    },
  };
}

export function cliE2eSendGate(skip = 0) {
  const arrival = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let open = false;
  let passed = 0;
  return {
    hook: async () => {
      if (open || passed++ < skip) return;
      arrival.resolve();
      await release.promise;
    },
    arrived: arrival.promise,
    release() {
      open = true;
      release.resolve();
    },
  };
}
