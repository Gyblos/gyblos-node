import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { startLoadRig } from '../support/concurrency-load/runner';

const SHORT_MS = 2_000;

void test('a load keeps its identity registry past the lifetime of a CLI case', async (context) => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  context.mock.method(AbortSignal, 'timeout', (ms: number) =>
    timeout(ms === CLI_E2E.hostMs ? SHORT_MS : ms),
  );
  const rig = await startLoadRig();
  try {
    await delay(SHORT_MS);
    const reply = await fetch(rig.registry.url);
    assert.ok(reply.status);
  } finally {
    await rig.close();
  }
});
