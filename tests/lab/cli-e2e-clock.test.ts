import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';

import { cliE2eClock } from '../support/cli-e2e-clock';

void test('CLI children see a clock jump only after buyer sessions renew', async () => {
  const workspace = await createAcceptanceWorkspace();
  try {
    const jump = 600_000;
    const before = Date.now();
    const clock = await cliE2eClock(workspace.root);
    let renewed = false;
    await clock.advance(jump, [
      async (now) => {
        assert.ok(now >= before + jump);
        assert.equal(await readFile(clock.path, 'utf8'), '0');
        renewed = true;
      },
    ]);
    assert.equal(renewed, true);
    assert.equal(await readFile(clock.path, 'utf8'), String(jump));
  } finally {
    await workspace.close();
  }
});
