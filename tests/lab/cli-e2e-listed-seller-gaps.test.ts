import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eAnySeller, cliE2eListed } from '../support/cli-e2e-listed';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

void test(
  'start --seller --prepare opens the channel of a seller found only in the index',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.MID);
      const buyer = await host.buyer([seller], cliE2eAnySeller(host));
      await cliE2eListed(host, seller);
      const running = await buyer.start([
        '--seller',
        seller.role.nodeId,
        '--prepare',
      ]);
      const result = await cliE2eUntil(
        async () =>
          running.stderr().match(/Channel not prepared: .*/)?.[0] ??
          ((await buyer.pool()).length === 1 ? 'prepared' : undefined),
        () => running.finished()?.stderr,
        'the channel is prepared or refused',
      );
      assert.equal(result, 'prepared');
    } finally {
      await host.close();
    }
  },
);

void test(
  'free answers keep working after buyer max sets a maximum',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.FREE);
      const buyer = await host.buyer([seller], (config) => {
        cliE2eAnySeller(host)(config);
        delete config.discovery!.paidAuto;
        config.request.maxAtomic = '0';
        config.request.priceCeilings = {
          inputAtomicPerMtok: '0',
          outputAtomicPerMtok: '0',
        };
      });
      await cliE2eListed(host, seller);
      await buyer.start();
      const before = await buyer.ask('synthetic question before the maximum');
      assert.equal(before.execution, 'free', JSON.stringify(before));
      assert.equal((await buyer.current().stop()).code, 0);

      assert.equal((await buyer.run(['buyer', 'max', '0.10'])).code, 0);
      await buyer.start();
      const after = await buyer.ask('synthetic question after the maximum');
      assert.deepEqual([after.execution, after.error], ['free', undefined]);
    } finally {
      await host.close();
    }
  },
);
