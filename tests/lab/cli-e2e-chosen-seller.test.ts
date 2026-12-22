import assert from 'node:assert/strict';
import { test } from 'node:test';

import { chatQuestions } from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eAnySeller, cliE2eListed } from '../support/cli-e2e-listed';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

void test(
  'with no seller in the settings, --seller with an id from buyer sellers answers from that seller in start and chat',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const other = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
      const chosen = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.MID);
      const buyer = await host.buyer([chosen], cliE2eAnySeller(host));
      await cliE2eListed(host, other);
      await cliE2eListed(host, chosen);
      const listed = await buyer.run(['buyer', 'sellers', '--json']);
      const { data } = JSON.parse(listed.stdout) as {
        data: { sellers: { nodeId: string }[] };
      };
      const id = data.sellers.find(
        (seller) => seller.nodeId === chosen.role.nodeId,
      )!.nodeId;
      const before = [chosen.generations(), other.generations()] as const;

      await buyer.start(['--seller', id]);
      const reply = await buyer.ask('synthetic question for a chosen seller');
      assert.equal((await buyer.current().stop()).code, 0);
      assert.deepEqual([reply.execution, reply.error], ['paid', undefined]);

      const chat = await buyer.run(
        ['buyer', 'chat', '--seller', id],
        chatQuestions('synthetic question in the chat'),
      );
      assert.equal(chat.code, 0, chat.stderr);
      assert.doesNotMatch(chat.stdout, /^Error: /m);
      assert.deepEqual(
        [chosen.generations() - before[0], other.generations() - before[1]],
        [2, 0],
      );
      assert.equal((await buyer.pool()).length, 1);
      assert.deepEqual(host.chain.errors(), []);
    } finally {
      await host.close();
    }
  },
);
