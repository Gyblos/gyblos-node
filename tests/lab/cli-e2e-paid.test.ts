import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { CLI_E2E_OFFERS, cliE2eHost } from '../support/cli-e2e-host';
import { CONTRACT_TEXT } from '../support/engine-contract';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const ANSWER = CONTRACT_TEXT.join('');
const DEPOSIT = 1_000_000n;

void test(
  'gyblos buyer init, two seller daemons, a free request and a paid request that opens one channel',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const free = await host.seller(CLI_E2E_OFFERS.FREE);
      const paid = await host.seller();
      const buyer = await host.buyer([free, paid]);
      assert.equal(buyer.init.code, 0);
      assert.match(buyer.init.stdout, /Configure a mainnet buyer\./);
      assert.match(buyer.init.stdout, /Buyer settings saved privately\./);
      assert.match(buyer.configText, /when_exhausted = "continue"/);
      assert.match(buyer.configText, /deposit_usdc = "1"/);
      assert.match(
        await readFile(buyer.configPath, 'utf8'),
        /direct_addresses = \[ "127\.0\.0\.1:/,
      );
      const funded = await buyer.balance();
      const sentBefore = host.chain.sent().length;

      await buyer.start(['--seller', free.role.nodeId]);
      const freeReply = await buyer.ask('synthetic free question');
      assert.equal(freeReply.status, 200);
      assert.equal(freeReply.execution, 'free');
      assert.equal(freeReply.content, ANSWER);
      assert.equal(freeReply.payment, undefined);
      assert.deepEqual(await buyer.pool(), []);
      assert.equal(await buyer.balance(), funded);
      assert.equal(host.chain.sent().length, sentBefore);
      const stopped = await buyer.current().stop();
      assert.equal(stopped.code, 0);
      assert.equal(stopped.signal, null);

      const paidBefore = paid.generations();
      await buyer.start(['--seller', paid.role.nodeId]);
      const paidReply = await buyer.ask('synthetic paid question');
      assert.equal(paidReply.status, 200);
      assert.equal(paidReply.execution, 'paid');
      assert.equal(paidReply.content, ANSWER);
      assert.deepEqual(paidReply.payment, {
        verdict: 'approved',
        expectedAtomic: '8',
        approvedAtomic: '8',
        cumulativeAtomic: '8',
        depositAtomic: String(DEPOSIT),
        continuation: undefined,
      });
      assert.equal(paid.generations(), paidBefore + 1);
      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.equal(pool[0]!.terms.sellerNodeId, paid.role.nodeId);
      assert.equal(pool[0]!.terms.depositAtomic, String(DEPOSIT));
      assert.equal(pool[0]!.uncertain, false);
      assert.equal(pool[0]!.stored?.snapshot?.state, 'open');
      assert.equal(pool[0]!.stored?.snapshot?.cumulativeAtomic, '8');
      assert.equal(await buyer.balance(), funded - DEPOSIT);
      assert.equal(host.chain.sent().length, sentBefore + 1);
      assert.deepEqual(host.chain.errors(), []);
      assert.ok(host.registry.counts().reads > 0);
      assert.equal(host.registry.counts().forbidden, 0);
      assert.equal(host.index.counts().forbidden, 0);
      assert.ok(host.index.counts().writes >= 4);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a second paid request and a restarted buyer reuse the open channel without another deposit',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const paid = await host.seller();
      const buyer = await host.buyer([paid]);
      const funded = await buyer.balance();
      await buyer.start();
      const first = await buyer.ask('synthetic first question');
      assert.equal(first.payment?.cumulativeAtomic, '8');
      const [opened] = await buyer.pool();
      const channelId = opened?.stored?.snapshot?.channelId;
      assert.ok(channelId);
      const sentAfterOpen = host.chain.sent().length;

      const second = await buyer.ask('synthetic second question');
      assert.equal(second.execution, 'paid');
      assert.equal(second.payment?.approvedAtomic, '8');
      assert.equal(second.payment?.cumulativeAtomic, '16');
      assert.equal(second.payment?.depositAtomic, String(DEPOSIT));

      const stopped = await buyer.current().stop();
      assert.equal(stopped.code, 0);
      await buyer.start();
      const third = await buyer.ask('synthetic question after restart');
      assert.equal(third.execution, 'paid');
      assert.equal(third.payment?.cumulativeAtomic, '24');
      assert.equal(third.payment?.continuation, undefined);

      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.equal(pool[0]!.stored?.snapshot?.channelId, channelId);
      assert.equal(pool[0]!.stored?.snapshot?.cumulativeAtomic, '24');
      assert.equal(await buyer.balance(), funded - DEPOSIT);
      assert.equal(host.chain.sent().length, sentAfterOpen);
      assert.equal(paid.generations(), 4);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
