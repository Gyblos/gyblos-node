import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  answeredBy,
  CUT_MOMENTS,
  cuttingSeller,
  killDuringAnswer,
  sellerChoice,
} from '../support/cli-e2e-cut-answer';
import { cliE2eHost } from '../support/cli-e2e-host';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const DEPOSIT = 1_000_000n;
const CUT = 'synthetic question cut short';
const OPTIONS = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.caseMs,
};
const DESKTOP = { desktopChosenPrices: true };

void test(
  'a buyer killed during several paid answers asks a third seller at once and then every seller again',
  OPTIONS,
  async () => {
    const host = await cliE2eHost();
    try {
      const first = await cuttingSeller(host);
      const second = await cuttingSeller(host);
      const third = await host.seller();
      const buyer = await host.buyer([first, second, third], () => {}, DESKTOP);
      const funded = await buyer.balance();
      await buyer.start();
      await killDuringAnswer(buyer, [first, second], CUT_MOMENTS.HALF, CUT);
      assert.deepEqual(
        (await buyer.pool()).map((entry) => entry.uncertain),
        [true, true],
      );

      await buyer.start();
      const other = await buyer.ask('synthetic other', sellerChoice(third));
      assert.equal(other.execution, 'paid', JSON.stringify(other));
      const replies = await Promise.all(
        [first, second].map((seller) =>
          answeredBy(buyer, seller, 'synthetic again'),
        ),
      );
      assert.deepEqual(
        replies.map((reply) => reply.execution),
        ['paid', 'paid'],
        JSON.stringify(replies),
      );
      for (const seller of [first, second]) assert.equal(seller.asked(CUT), 1);
      assert.equal(await buyer.balance(), funded - 3n * DEPOSIT);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
