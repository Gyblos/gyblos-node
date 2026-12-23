import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';

import { chatQuestions } from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import {
  cliE2eAnySeller,
  cliE2eIsListed,
  cliE2eListed,
} from '../support/cli-e2e-listed';
import { chatRefusal, PINNED_TEXTS } from '../support/cli-e2e-refusals';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const REJECTED = 'PINNED_SELLER_REJECTED';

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

void test(
  'a chosen seller that is stopped or above the price limits is refused, and no other seller is asked or paid',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const other = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
      const buyer = await host.buyer([other], cliE2eAnySeller(host));
      await cliE2eListed(host, other);
      const others = other.generations();

      await buyer.start();
      const automatic = await buyer.ask('synthetic question for any seller');
      assert.equal(automatic.execution, 'paid', JSON.stringify(automatic));
      assert.equal((await buyer.current().stop()).code, 0);
      assert.equal(other.generations(), others + 1);

      const chosen = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.MID);
      const costly = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.HIGH,
      );
      for (const seller of [chosen, costly]) await cliE2eListed(host, seller);
      const expensive = costly.generations();
      await buyer.start(['--seller', chosen.role.nodeId]);
      const first = await buyer.ask('synthetic question for a chosen seller');
      assert.equal(first.execution, 'paid', JSON.stringify(first));
      const paid = chosen.generations();
      const sent = host.chain.sent().length;
      await chosen.current().stop();
      const stopped = await buyer.ask('synthetic question while it is stopped');
      assert.deepEqual([stopped.error, stopped.neverSent], [REJECTED, true]);
      assert.equal((await buyer.current().stop()).code, 0);

      const refusal = (nodeId: string) => chatRefusal(buyer, nodeId);
      const offline = await refusal(chosen.role.nodeId);
      assert.ok(offline.includes(PINNED_TEXTS.offline), offline);

      await buyer.start(['--seller', costly.role.nodeId]);
      const above = await buyer.ask('synthetic question above the limits');
      assert.deepEqual([above.error, above.neverSent], [REJECTED, true]);
      assert.equal((await buyer.current().stop()).code, 0);

      const price = await refusal(costly.role.nodeId);
      assert.ok(price.includes(PINNED_TEXTS.price), price);

      await buyer.start(['--seller', 'ab'.repeat(32)]);
      const unknown = await buyer.ask('synthetic question for nobody');
      assert.deepEqual([unknown.error, unknown.neverSent], [REJECTED, true]);
      assert.equal((await buyer.current().stop()).code, 0);
      const nobody = await refusal('ab'.repeat(32));
      assert.ok(nobody.includes(PINNED_TEXTS.unknown), nobody);
      assert.deepEqual(
        [other.generations(), chosen.generations(), costly.generations()],
        [others + 1, paid, expensive],
      );
      assert.equal(host.chain.sent().length, sent);

      const raised = await buyer.run(['buyer', 'auto', '200', '400']);
      assert.equal(raised.code, 0, raised.stderr);
      await buyer.start(['--seller', costly.role.nodeId]);
      const within = await buyer.ask('synthetic question within the limits');
      assert.equal(within.execution, 'paid', JSON.stringify(within));
      assert.deepEqual(
        [other.generations(), costly.generations()],
        [others + 1, expensive + 1],
      );
      assert.deepEqual(host.chain.errors(), []);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a configured seller this buyer never used is called offline, not unknown, once it stopped and left the index',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
      const buyer = await host.buyer([seller]);
      await seller.current().stop();
      await host.advance(2 * PUBLIC_RECORD_LIMITS.presenceLifetimeMs);
      assert.equal(await cliE2eIsListed(host, seller), false);
      const sent = host.chain.sent().length;
      const shown = await chatRefusal(buyer, seller.role.nodeId);
      assert.ok(shown.includes(PINNED_TEXTS.offline), shown);
      assert.deepEqual(await buyer.pool(), []);
      assert.equal(host.chain.sent().length, sent);
    } finally {
      await host.close();
    }
  },
);
