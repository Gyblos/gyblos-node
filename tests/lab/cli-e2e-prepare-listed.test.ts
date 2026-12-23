import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';

import { CHAT_ROOMY_CEILINGS } from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eAnySeller, cliE2eListed } from '../support/cli-e2e-listed';
import { PINNED_TEXTS } from '../support/cli-e2e-refusals';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;

const NATIVE_CASE = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.caseMs,
};
const NOT_PREPARED = 'Channel not prepared: PINNED_SELLER_REJECTED. ';
const BELOW_ONE_TOKEN_PAIR = '200';

async function preparation(buyer: Buyer, nodeId: string) {
  const running = await buyer.start(['--seller', nodeId, '--prepare']);
  return cliE2eUntil(
    async () =>
      running.stderr().match(/^Channel not prepared: .*$/m)?.[0] ??
      (await buyer.pool()).find(
        (row) => row.stored?.snapshot.state === 'open' && !row.requestId,
      ),
    () => running.finished()?.stderr,
    'the channel prepared or refused',
  );
}

void test(
  'start --seller --prepare opens the channel of exactly that seller when it is only in the index, and the first question uses it',
  NATIVE_CASE,
  async () => {
    const host = await cliE2eHost();
    try {
      const other = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
      const chosen = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.MID);
      const buyer = await host.buyer([chosen], cliE2eAnySeller(host));
      await cliE2eListed(host, other);
      await cliE2eListed(host, chosen);
      const funded = await buyer.balance();
      const before = [chosen.generations(), other.generations()] as const;

      const prepared = await preparation(buyer, chosen.role.nodeId);
      assert.ok(typeof prepared === 'object', String(prepared));
      assert.equal(prepared.terms.sellerNodeId, chosen.role.nodeId);
      assert.equal(
        funded - (await buyer.balance()),
        BigInt(prepared.terms.depositAtomic),
      );
      assert.equal(chosen.generations(), before[0]);
      const sent = host.chain.sent().length;

      const reply = await buyer.ask('synthetic question after preparing');
      assert.deepEqual([reply.execution, reply.error], ['paid', undefined]);
      assert.equal(host.chain.sent().length, sent);
      const pool = await buyer.pool();
      assert.deepEqual(
        pool.map((row) => row.stored?.snapshot.channelId),
        [prepared.stored?.snapshot.channelId],
      );
      assert.deepEqual(
        [chosen.generations(), other.generations()],
        [before[0] + 1, before[1]],
      );
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'start --seller --prepare deposits nothing for a listed seller that cannot answer within the prices, the maximum or the model of the buyer, and says which one and what to do',
  NATIVE_CASE,
  async () => {
    const host = await cliE2eHost();
    try {
      const costly = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.HIGH,
      );
      await cliE2eListed(host, costly);
      const answered = costly.generations();
      const sent = host.chain.sent().length;
      const refused = async (
        nodeId: string,
        adjust: (config: BuyerSelectionConfig) => void,
      ) => {
        const buyer = await host.buyer([costly], (config) => {
          cliE2eAnySeller(host)(config);
          adjust(config);
        });
        const funded = await buyer.balance();
        const result = await preparation(buyer, nodeId);
        assert.equal((await buyer.current().stop()).code, 0);
        assert.deepEqual(await buyer.pool(), []);
        assert.deepEqual(await buyer.balance(), funded);
        return result;
      };
      const roomy = (config: BuyerSelectionConfig) => {
        config.request.priceCeilings = CHAT_ROOMY_CEILINGS;
      };
      const results = [
        await refused(costly.role.nodeId, () => undefined),
        await refused(costly.role.nodeId, (config) => {
          roomy(config);
          config.request.maxAtomic = BELOW_ONE_TOKEN_PAIR;
        }),
        await refused(costly.role.nodeId, (config) => {
          roomy(config);
          config.request.selection.modelId = 'synthetic/other-model';
        }),
        await refused('ab'.repeat(32), roomy),
      ];
      assert.deepEqual(
        results,
        [
          PINNED_TEXTS.price,
          PINNED_TEXTS.maximum,
          PINNED_TEXTS.model,
          PINNED_TEXTS.unknown,
        ].map((text) => NOT_PREPARED + text),
      );
      assert.equal(host.chain.sent().length, sent);
      assert.equal(costly.generations(), answered);
      const able = await host.buyer([costly], (config) => {
        cliE2eAnySeller(host)(config);
        roomy(config);
      });
      const opened = await preparation(able, costly.role.nodeId);
      assert.equal(typeof opened, 'object', String(opened));
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
