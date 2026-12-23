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
import { cliE2eSlow } from '../support/cli-e2e-slow';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const DEPOSIT = 10_000n;
const CHARGE = 728n;

void test(
  'a question that needs a new channel because the deposit is spent is answered once on that channel',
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
      cliE2eSlow(host);
      await buyer.start();
      for (let index = 1n; index <= 2n; index++) {
        const reply = await buyer.ask(`synthetic question ${index}`);
        assert.equal(
          reply.payment?.cumulativeAtomic,
          String(index * CHARGE),
          paidReply(buyer, reply),
        );
      }
      const renewed = await buyer.ask('synthetic question after the deposit');
      assert.equal(renewed.execution, 'paid', paidReply(buyer, renewed));
      assert.equal(renewed.payment?.cumulativeAtomic, String(CHARGE));
      assert.equal(
        renewed.payment.continuation?.sellerNodeId,
        seller.role.nodeId,
      );
      assert.equal(seller.generations(), 3);
      assert.equal(host.chain.sent().length, before + 3);
      assertCliE2eMoney(await cliE2eMoney(host, buyer), {
        funded,
        charged: CHARGE,
        settled: 2n * CHARGE,
      });
      assert.deepEqual(host.chain.errors(), []);
      assert.deepEqual(host.chain.failures(), []);
    } finally {
      await host.close();
    }
  },
);
