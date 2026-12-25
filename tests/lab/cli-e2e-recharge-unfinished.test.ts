import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eHost } from '../support/cli-e2e-host';
import { askLong, lowChannel } from '../support/cli-e2e-low-channel';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

void test(
  'gyblos buyer: a seller that never completes a recharge is replaced by a new channel within the same question',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async (t) => {
    const host = await cliE2eHost();
    try {
      const { buyer } = await lowChannel(host, () => new Promise(() => {}));
      const started = performance.now();
      const reply = await askLong(buyer, 'three');
      t.diagnostic(`${JSON.stringify(reply)} ${performance.now() - started}`);
      assert.deepEqual(reply, [200, undefined]);
      assert.deepEqual(host.chain.errors(), []);
    } finally {
      await host.close();
    }
  },
);
