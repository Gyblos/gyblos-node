import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eHost } from '../support/cli-e2e-host';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const DEPOSIT = 1_000_000n;

void test(
  'a buyer pinned to a second seller opens its own channel while the first channel stays open',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const first = await host.seller();
      const second = await host.seller();
      const buyer = await host.buyer([first, second]);
      const funded = await buyer.balance();
      await buyer.start(['--seller', first.role.nodeId]);
      const opened = await buyer.ask('synthetic question for the first seller');
      assert.equal(opened.execution, 'paid');
      assert.equal(opened.payment?.cumulativeAtomic, '8');
      assert.equal((await buyer.current().stop()).code, 0);
      const sent = host.chain.sent().length;
      const secondBefore = second.generations();

      await buyer.start(['--seller', second.role.nodeId]);
      const reply = await buyer.ask('synthetic question for the second seller');
      assert.equal(reply.execution, 'paid');
      assert.equal(reply.payment?.cumulativeAtomic, '8');
      assert.equal(reply.payment?.depositAtomic, String(DEPOSIT));
      assert.equal(second.generations(), secondBefore + 1);
      assert.equal(host.chain.sent().length, sent + 1);
      const pool = await buyer.pool();
      assert.deepEqual(
        pool.map((entry) => entry.terms.sellerNodeId).sort(),
        [first.role.nodeId, second.role.nodeId].sort(),
      );
      assert.equal(await buyer.balance(), funded - 2n * DEPOSIT);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'with a shared total, each seller gets its own deposit and later requests reuse an open channel',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const first = await host.seller();
      const second = await host.seller();
      const buyer = await host.buyer([first, second], (config) => {
        const { renewalBudgetAtomic, whenExhausted, ...session } =
          config.session!;
        assert.ok(renewalBudgetAtomic && whenExhausted);
        config.session = { ...session, totalDepositAtomic: '2000000' };
      });
      const funded = await buyer.balance();
      for (const seller of [first, second]) {
        await buyer.start(['--seller', seller.role.nodeId]);
        const before = seller.generations();
        const reply = await buyer.ask('synthetic pinned question');
        assert.equal(reply.execution, 'paid');
        assert.equal(reply.payment?.cumulativeAtomic, '8');
        assert.equal(reply.payment?.depositAtomic, String(DEPOSIT));
        assert.equal(seller.generations(), before + 1);
        assert.equal((await buyer.current().stop()).code, 0);
      }
      const deposits = host.chain.sent().length;
      assert.equal(await buyer.balance(), funded - 2n * DEPOSIT);
      const pinned = await buyer.pool();
      assert.deepEqual(
        pinned.map((entry) => entry.terms.sellerNodeId).sort(),
        [first.role.nodeId, second.role.nodeId].sort(),
      );

      await buyer.start();
      const served = [first.generations(), second.generations()];
      for (let index = 0; index < 3; index++) {
        const reply = await buyer.ask('synthetic unpinned question');
        assert.equal(reply.execution, 'paid');
        assert.equal(reply.payment?.approvedAtomic, '8');
        assert.equal(reply.payment?.depositAtomic, String(DEPOSIT));
        assert.equal(reply.payment?.continuation, undefined);
      }
      assert.equal(
        first.generations() - served[0]! + (second.generations() - served[1]!),
        3,
      );
      assert.equal(host.chain.sent().length, deposits);
      assert.equal(await buyer.balance(), funded - 2n * DEPOSIT);
      const pool = await buyer.pool();
      assert.equal(pool.length, 2);
      assert.equal(
        pool.reduce(
          (total, entry) =>
            total + BigInt(entry.stored?.snapshot?.cumulativeAtomic ?? '0'),
          0n,
        ),
        40n,
      );
      assert.ok(pool.every((entry) => entry.uncertain === false));
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
