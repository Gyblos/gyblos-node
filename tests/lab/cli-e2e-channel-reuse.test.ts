import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const ONE_USDC = '1000000';

void test(
  'default policy: several short paid messages to one seller share one channel and one deposit',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
      const buyer = await host.buyer([seller], (config) => {
        config.request.maxAtomic = ONE_USDC;
        config.session = { ...config.session, depositAtomic: ONE_USDC };
      });
      await buyer.start();
      const first = await buyer.ask('short question one');
      assert.equal(first.execution, 'paid');
      const [opened] = await buyer.pool();
      const channelId = opened?.stored?.snapshot?.channelId;
      assert.ok(channelId);
      const sent = host.chain.sent().length;

      for (const content of ['short question two', 'short question three']) {
        const reply = await buyer.ask(content);
        assert.equal(reply.execution, 'paid');
        assert.equal(reply.payment?.continuation, undefined);
        assert.equal(reply.payment?.depositAtomic, ONE_USDC);
      }

      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.equal(pool[0]!.stored?.snapshot?.channelId, channelId);
      assert.equal(pool[0]!.stored?.snapshot?.state, 'open');
      assert.equal(host.chain.sent().length, sent);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
