import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cliE2eSendGate } from './support/cli-e2e-clock';

void test(
  'a send gate that nothing reaches fails with a message',
  { timeout: 3000 },
  async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const gate = cliE2eSendGate();
    t.mock.timers.tick(60_000);
    const alive = setInterval(() => {}, 1000);
    t.after(() => clearInterval(alive));
    await assert.rejects(
      gate.arrived,
      /Timed out waiting: the buyer or the seller sends a transaction/,
    );
  },
);
