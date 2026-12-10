import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

import { LOCALHOST } from '@gyblos/config';

import { CLI_E2E } from './cli-e2e-constants';

export async function cliE2eFreePort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, LOCALHOST, resolve);
  });
  const location = server.address();
  assert.ok(location && typeof location !== 'string');
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return location.port;
}

export async function cliE2eUntil<T>(
  read: () => Promise<T | undefined>,
  failed: () => string | undefined,
  description: string,
) {
  const deadline = Date.now() + CLI_E2E.readyMs;
  for (;;) {
    const value = await read().catch(() => undefined);
    if (value !== undefined) return value;
    const failure = failed();
    if (failure !== undefined)
      assert.fail(`${description} failed before ready: ${failure}`);
    if (Date.now() > deadline) assert.fail(`Timed out waiting: ${description}`);
    await delay(CLI_E2E.pollMs);
  }
}
