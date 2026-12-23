import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buyerChannelRows } from '@gyblos/node/buyer-channels';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { sellerChoice, sellerRow } from '../support/cli-e2e-cut-answer';
import {
  inspector,
  READY_MS,
  slowChain,
  usable,
} from '../support/cli-e2e-slow-opening';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

void test(
  'a prepared channel is listed as open within seconds of its deposit, without a question or a restart',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const { host, first, second, buyer, deposits } = await slowChain();
    try {
      const inspect = await inspector(buyer);
      for (const seller of [first, second]) {
        await buyer.prepare(sellerChoice(seller));
        await cliE2eUntil(
          async () => {
            const row = await sellerRow(buyer, seller);
            return (
              (row?.stored?.snapshot.state === SESSION_STATES.OPEN &&
                row.requestId === null) ||
              undefined
            );
          },
          () => buyer.current().finished()?.stderr,
          'the opened channel',
        );
        await cliE2eUntil(
          async () =>
            buyerChannelRows(await buyer.pool(), Date.now()).every(
              (row) => !row.depositPending,
            ) || undefined,
          () => buyer.current().finished()?.stderr,
          'the deposit recorded as landed',
          READY_MS,
        );
      }
      for (const answer of await Promise.all(
        [first, second, first].map(inspect),
      ))
        usable(answer);
      assert.equal(deposits(), 2);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
