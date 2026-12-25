import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { assertCliE2eMoney, cliE2eMoney } from '../support/cli-e2e-money';
import { paidReply } from '../support/cli-e2e-seller-failures';
import { CLI_E2E_SLOW, cliE2eSlow } from '../support/cli-e2e-slow';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const DEPOSIT = 20_000n;
const CHARGE = 728n;
const QUESTIONS = 16n;

void test(
  'a channel that runs low is recharged in the background and the next question does not wait for the chain',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.HIGH,
      );
      const buyer = await host.buyer([seller], (config) => {
        config.request.maxAtomic = '9000';
        config.request.priceCeilings = {
          inputAtomicPerMtok: '200000000',
          outputAtomicPerMtok: '400000000',
        };
        config.session = { ...config.session!, depositAtomic: String(DEPOSIT) };
      });
      const funded = await buyer.balance();
      const before = host.chain.sent().length;
      await buyer.start();
      const ask = async (index: bigint) => {
        const reply = await buyer.ask(`synthetic question ${index}`);
        assert.equal(
          reply.payment?.cumulativeAtomic,
          String(index * CHARGE),
          paidReply(buyer, reply),
        );
      };
      await ask(1n);
      cliE2eSlow(host);
      for (let index = 2n; index <= QUESTIONS; index++) await ask(index);
      const money = await cliE2eUntil(
        async () => {
          const now = await cliE2eMoney(host, buyer);
          const [row] = now.rows;
          return row?.depositAtomic !== String(DEPOSIT) ? now : undefined;
        },
        () => undefined,
        'the channel is recharged',
      );
      assert.equal(host.chain.sent().length, before + 2);
      const started = performance.now();
      await ask(QUESTIONS + 1n);
      assert.ok(performance.now() - started < CLI_E2E_SLOW.finalMs);
      assert.equal(host.chain.sent().length, before + 2);
      const after = await cliE2eMoney(host, buyer);
      assert.equal(after.rows[0]?.channelId, money.rows[0]?.channelId);
      assertCliE2eMoney(after, {
        funded,
        charged: (QUESTIONS + 1n) * CHARGE,
        settled: 0n,
      });
      assert.deepEqual(host.chain.errors(), []);
      assert.deepEqual(host.chain.failures(), []);
    } finally {
      await host.close();
    }
  },
);
