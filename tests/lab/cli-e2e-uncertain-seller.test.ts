import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  answeredBy,
  CUT_MOMENTS,
  cuttingSeller,
  killDuringAnswer,
  sellerChoice,
  sellerRow,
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

for (const moment of Object.values(CUT_MOMENTS))
  void test(
    `a buyer killed at the ${moment} of a paid answer asks another seller at once and the same seller again without doing anything`,
    OPTIONS,
    async () => {
      const host = await cliE2eHost();
      try {
        const first = await cuttingSeller(host);
        const second = await host.seller();
        const buyer = await host.buyer([first, second], () => {}, DESKTOP);
        const funded = await buyer.balance();
        await buyer.start();
        const before = await buyer.ask('synthetic before', sellerChoice(first));
        assert.equal(before.execution, 'paid', JSON.stringify(before));
        await killDuringAnswer(buyer, [first], moment, CUT);

        await buyer.start();
        const automatic = await buyer.ask('synthetic automatic');
        const paid = await buyer.ask(
          'synthetic other paid',
          sellerChoice(second),
        );
        assert.equal(paid.execution, 'paid', JSON.stringify(paid));
        assert.equal(automatic.status, 200, JSON.stringify(automatic));

        const again = await answeredBy(buyer, first, 'synthetic again');
        assert.equal(again.execution, 'paid', JSON.stringify(again));
        const row = await sellerRow(buyer, first);
        assert.equal(row?.uncertain, false);
        assert.equal(first.asked(CUT), 1);
        assert.equal(await buyer.balance(), funded - 2n * DEPOSIT);
        assert.equal((await buyer.pool()).length, 2);
        assert.equal(host.externalBlocked(), false);
      } finally {
        await host.close();
      }
    },
  );
