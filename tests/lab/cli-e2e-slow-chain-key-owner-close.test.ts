import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { CLI_E2E_PRICES } from '../support/cli-e2e-host';
import { keyRig, OPTIONS } from '../support/cli-e2e-slow-key';

void test(
  'an API key waits for a question of the owner after gyblos buyer channels close, also when the buyer starts again',
  OPTIONS,
  async () => {
    const { host, seller, buyer, key, paid, state } = await keyRig(
      CLI_E2E_PRICES.LOW,
    );
    try {
      await paid(key);
      assert.equal((await buyer.current().stop()).code, 0);
      const closed = await buyer.run([
        'buyer',
        'channels',
        'close',
        seller.role.nodeId,
      ]);
      assert.equal(closed.code, 0, closed.stdout + closed.stderr);
      assert.equal(await state(), SESSION_STATES.CLOSED);
      await buyer.start();
      const refused = await key.ask('synthetic question after the close');
      assert.equal(refused.error, SESSION_CODES.CLOSED);
      assert.equal(refused.neverSent, true);
      assert.equal(seller.generations(), 1);
      await paid(buyer);
      await paid(key);
      assert.equal(seller.generations(), 3);
      assert.deepEqual(host.chain.errors(), []);
    } finally {
      await host.close();
    }
  },
);
