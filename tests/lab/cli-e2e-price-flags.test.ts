import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CHAT_ROOMY_CEILINGS,
  chatAnswerCount,
  chatApprovals,
  chatQuestions,
  repriceSeller,
} from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eAnySeller, cliE2eListed } from '../support/cli-e2e-listed';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const RAISED_4 = { input: '104', output: '208' };
const RAISED_10 = { input: '110', output: '220' };
const REFUSED = [0, [], 'PAYMENT_SESSION_PRICE_CHANGED', 0];

function chatOver(host: Awaited<ReturnType<typeof cliE2eHost>>) {
  return async (
    seller: Awaited<ReturnType<typeof host.seller>>,
    buyer: Awaited<ReturnType<typeof host.buyer>>,
    flags: readonly string[],
  ) => {
    const before = seller.generations();
    const chat = await buyer.run(
      ['buyer', 'chat', ...flags],
      chatQuestions('synthetic question at one price'),
    );
    return [
      chatAnswerCount(chat.stdout),
      chatApprovals(chat.stdout).map((approval) => approval.approvedAtomic),
      /^Error: (\S+)$/m.exec(chat.stdout)?.[1],
      seller.generations() - before,
    ];
  };
}

void test(
  'chat with a chosen seller pays a raised price only within --price-tolerance 5 or with --accept-price-change',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.HIGH,
      );
      const buyer = await host.buyer([seller], (config) => {
        config.request.priceCeilings = CHAT_ROOMY_CEILINGS;
      });
      const chosen = ['--seller', seller.role.nodeId];
      const chat = (...flags: string[]) =>
        chatOver(host)(seller, buyer, [...chosen, ...flags]);
      const tolerated = ['--price-tolerance', '5'];

      assert.deepEqual(await chat(), [1, ['728'], undefined, 1]);
      await repriceSeller(host, seller, RAISED_4);
      assert.deepEqual(await chat(), REFUSED);
      assert.deepEqual(await chat(...tolerated), [1, ['758'], undefined, 1]);
      assert.deepEqual(await chat(), REFUSED);

      await repriceSeller(host, seller, RAISED_10);
      assert.deepEqual(await chat(...tolerated), REFUSED);
      const accepted = [1, ['801'], undefined, 1];
      assert.deepEqual(await chat('--accept-price-change'), accepted);
      assert.deepEqual(await chat(), accepted);
      assert.equal((await buyer.pool()).length, 1);
      assert.deepEqual(host.chain.errors(), []);
    } finally {
      await host.close();
    }
  },
);

void test(
  'chat with any seller pays a raised price within the saved limits only with --auto-price-ceilings',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.HIGH,
      );
      const buyer = await host.buyer([seller], (config) => {
        cliE2eAnySeller(host)(config);
        config.request.priceCeilings = CHAT_ROOMY_CEILINGS;
      });
      const chat = (...flags: string[]) => chatOver(host)(seller, buyer, flags);
      await cliE2eListed(host, seller);
      assert.deepEqual(await chat(), [1, ['728'], undefined, 1]);
      await repriceSeller(host, seller, RAISED_10);
      await cliE2eListed(host, seller);
      assert.deepEqual(await chat(), REFUSED);
      assert.deepEqual(await chat('--auto-price-ceilings'), [
        1,
        ['801'],
        undefined,
        1,
      ]);
      assert.deepEqual(await chat(), REFUSED);
      assert.equal((await buyer.pool()).length, 1);
      assert.deepEqual(host.chain.errors(), []);
    } finally {
      await host.close();
    }
  },
);
