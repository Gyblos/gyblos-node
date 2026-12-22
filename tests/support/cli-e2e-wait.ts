import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

import { CLI_E2E } from './cli-e2e-constants';

export async function cliE2eUntil<T>(
  read: () => Promise<T | undefined>,
  failed: () => string | undefined,
  description: string,
  timeoutMs: number = CLI_E2E.readyMs,
) {
  const deadline = Date.now() + timeoutMs;
  let refused: unknown;
  for (;;) {
    const value = await read().catch((error: unknown) => {
      refused = error;
      return undefined;
    });
    if (value !== undefined) return value;
    const failure = failed();
    if (failure !== undefined)
      assert.fail(`${description} failed before ready: ${failure}`);
    if (Date.now() > deadline)
      assert.fail(
        `Timed out waiting: ${description}${refused === undefined ? '' : ` (last refusal: ${String(refused)})`}`,
      );
    await delay(CLI_E2E.pollMs);
  }
}

export function cliE2eRunReady(statusPath: string, runId: string) {
  return async () => {
    const status: unknown = JSON.parse(await readFile(statusPath, 'utf8'));
    return typeof status === 'object' &&
      status !== null &&
      'status' in status &&
      status.status === 'ready' &&
      'runId' in status &&
      status.runId === runId
      ? true
      : undefined;
  };
}
