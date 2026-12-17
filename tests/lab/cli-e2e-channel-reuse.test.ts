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
        config.session = { ...config.session!, depositAtomic: ONE_USDC };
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

const MINIMUM_DEPOSIT = '10000';

void test(
  'a question whose maximum exceeds the remaining deposit replaces the channel',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.MID);
      const buyer = await host.buyer([seller], (config) => {
        config.request.maxAtomic = MINIMUM_DEPOSIT;
        config.session = { ...config.session!, depositAtomic: MINIMUM_DEPOSIT };
      });
      await buyer.start();
      const first = await buyer.ask('short question one');
      assert.equal(first.payment?.continuation, undefined);
      const [opened] = await buyer.pool();
      const channelId = opened?.stored?.snapshot?.channelId;
      assert.ok(channelId);

      const second = await buyer.ask('a longer question '.repeat(128));
      assert.equal(second.execution, 'paid');
      assert.deepEqual(second.payment?.continuation, {
        depositAtomic: MINIMUM_DEPOSIT,
        sellerNodeId: seller.role.nodeId,
      });
      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.notEqual(pool[0]!.stored?.snapshot?.channelId, channelId);
      assert.equal(pool[0]!.stored?.snapshot?.state, 'open');
      assert.deepEqual(host.chain.errors(), []);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a wallet funded with exactly one deposit keeps its channel for the next short question',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
      const buyer = await host.buyer(
        [seller],
        (config) => {
          config.request.maxAtomic = ONE_USDC;
          config.pinnedNodeId = seller.role.nodeId;
          config.session = { ...config.session!, depositAtomic: ONE_USDC };
        },
        { usdcAtomic: 1_000_000n },
      );
      await buyer.start();
      const first = await buyer.ask('short question one');
      assert.equal(first.execution, 'paid');
      const [opened] = await buyer.pool();
      const channelId = opened?.stored?.snapshot?.channelId;
      assert.ok(channelId);

      const second = await buyer.ask('short question two');
      assert.equal(second.execution, 'paid');
      assert.equal(second.payment?.continuation, undefined);
      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.equal(pool[0]!.stored?.snapshot?.channelId, channelId);
      assert.deepEqual(host.chain.errors(), []);
    } finally {
      await host.close();
    }
  },
);
