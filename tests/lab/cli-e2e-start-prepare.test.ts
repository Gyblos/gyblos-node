import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { sellerRow } from '../support/cli-e2e-cut-answer';
import { paidReply } from '../support/cli-e2e-seller-failures';
import { READY_MS, slowChain } from '../support/cli-e2e-slow-opening';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

for (const moment of ['at once', 'while its deposit is on its way'])
  void test(
    `a question asked ${moment} after "gyblos buyer start --prepare" is answered on the prepared channel`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async () => {
      const { host, first, buyer, deposits } = await slowChain(true);
      try {
        if (moment !== 'at once')
          await cliE2eUntil(
            async () =>
              (await sellerRow(buyer, first))?.stored?.openingPending ||
              undefined,
            () => buyer.current().finished()?.stderr,
            'the deposit on its way',
            READY_MS,
          );
        assert.equal(deposits(), 0);
        for (const question of ['first question', 'second question']) {
          const reply = await buyer.ask(question);
          assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
          assert.equal(deposits(), 1);
        }
        const [channel, ...others] = await buyer.pool();
        assert.deepEqual(others, []);
        assert.equal(channel?.stored?.snapshot.state, SESSION_STATES.OPEN);
        assert.equal(channel.stored.openingPending, undefined);
        assert.deepEqual(host.chain.errors(), []);
        assert.equal(host.externalBlocked(), false);
      } finally {
        await host.close();
      }
    },
  );
