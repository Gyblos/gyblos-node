import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  answeredBy,
  cuttingSeller,
  killBeforeChannelRecord,
  sellerChoice,
  sellerRow,
} from '../support/cli-e2e-cut-answer';
import { cliE2eHost } from '../support/cli-e2e-host';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const OPTIONS = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.caseMs,
};
const DESKTOP = { desktopChosenPrices: true };

for (const withdrawn of [false, true])
  void test(
    `a buyer killed before its used channel records the question${withdrawn ? ', then withdrawn,' : ''} asks another seller at once and the same seller within a minute and a half`,
    OPTIONS,
    async () => {
      const host = await cliE2eHost();
      try {
        const first = await cuttingSeller(host);
        const second = await host.seller();
        const buyer = await host.buyer([first, second], () => {}, DESKTOP);
        await buyer.start();
        const before = await buyer.ask('synthetic before', sellerChoice(first));
        assert.equal(before.execution, 'paid', JSON.stringify(before));
        await killBeforeChannelRecord(buyer, first);
        assert.equal((await sellerRow(buyer, first))?.uncertain, true);
        if (withdrawn) {
          const withdraw = await buyer.run(['buyer', 'withdraw', '--yes']);
          assert.ok([0, 2].includes(withdraw.code ?? -1), withdraw.stderr);
        }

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
        assert.equal((await sellerRow(buyer, first))?.uncertain, false);
        assert.equal(host.externalBlocked(), false);
      } finally {
        await host.close();
      }
    },
  );
