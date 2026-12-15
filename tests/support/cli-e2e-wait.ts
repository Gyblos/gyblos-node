import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

import { CLI_E2E } from './cli-e2e-constants';

export async function cliE2eUntil<T>(
  read: () => Promise<T | undefined>,
  failed: () => string | undefined,
  description: string,
  timeoutMs: number = CLI_E2E.readyMs,
) {
  const deadline = Date.now() + timeoutMs;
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
