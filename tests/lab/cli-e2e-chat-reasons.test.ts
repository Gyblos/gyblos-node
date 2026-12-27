import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FREE_BUYER_CODES } from '@gyblos/buyer/constants';

import { chatQuestions } from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import { CLI_E2E_OFFERS, cliE2eHost } from '../support/cli-e2e-host';
import { cliE2eAnySeller, cliE2eListed } from '../support/cli-e2e-listed';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

void test(
  'chat with the index down says no seller can be found and that nothing was sent, with and without a chosen seller',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.PAID);
      const buyer = await host.buyer([seller], cliE2eAnySeller(host));
      await cliE2eListed(host, seller);
      const before = seller.generations();
      host.index.available(false);
      for (const flags of [[], ['--seller', seller.role.nodeId]]) {
        const chat = await buyer.run(
          ['buyer', 'chat', ...flags],
          chatQuestions('synthetic question'),
        );
        assert.ok(
          chat.stdout.endsWith(
            [
              '',
              `Error: ${FREE_BUYER_CODES.UNAVAILABLE}`,
              'No seller offer is available for this model.',
              'The request was never sent; nothing was charged. No retry was made.',
              '',
            ].join('\n'),
          ),
          chat.stdout,
        );
        assert.equal(chat.stderr, '');
      }
      assert.equal(seller.generations(), before);
      assert.deepEqual(await buyer.pool(), []);
    } finally {
      await host.close();
    }
  },
);
