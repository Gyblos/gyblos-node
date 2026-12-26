import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BUYER_CHANNEL_OBSERVATION } from '@gyblos/buyer/constants';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { settlementShares } from '@gyblos/protocol/payment-binding';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eHost } from '../support/cli-e2e-host';
import {
  cliE2eSellerClose,
  cliE2eSellerJournal,
} from '../support/cli-e2e-seller-channel';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const DEPOSIT = 1_000_000n;
const CHARGE = 8n;
const ANSWER_MS = CLI_E2E.slowChain
  ? 60_000
  : BATCH_SESSION_DEFAULTS.operationMs;
const QUESTION = 'synthetic question on the closed channel';

void test(
  'a question on a channel the seller closed while the buyer reuse window is fresh is answered once, promptly, on a new paid channel with the same seller, without losing money',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      const funded = await buyer.balance();
      const generated = (content: string) =>
        seller.engine.seen.filter(
          (seen) =>
            seen.url === '/v1/chat/completions' && seen.body.includes(content),
        ).length;
      await buyer.start(['--seller', seller.role.nodeId]);
      for (const content of ['one', 'two']) {
        const reply = await buyer.ask(`synthetic question ${content}`);
        assert.equal(reply.execution, 'paid', JSON.stringify(reply));
      }
      const answered = performance.now();
      const [opened] = await buyer.pool();
      const channelId = opened?.stored?.snapshot.channelId;
      assert.ok(channelId);
      const sent = host.chain.sent().length;

      assert.equal((await seller.current().stop()).code, 0);
      const close = () =>
        cliE2eSellerClose(seller.home.environment, host.chain.url);
      const settled = CLI_E2E.slowChain
        ? await cliE2eUntil(close, () => undefined, 'the seller closes')
        : await close();
      assert.equal(settled.channelId, channelId);
      assert.equal(settled.chargedAtomic, String(2n * CHARGE));
      assert.equal(settled.refundedAtomic, String(DEPOSIT - 2n * CHARGE));
      assert.equal(
        (await cliE2eSellerJournal(seller.home.environment)).state,
        'closed',
      );
      assert.equal(await buyer.balance(), funded - 2n * CHARGE);
      await seller.start();

      const started = performance.now();
      assert.ok(started - answered < BUYER_CHANNEL_OBSERVATION.refreshMs);
      const reopened = await buyer.ask(QUESTION);
      const elapsedMs = performance.now() - started;
      assert.equal(reopened.execution, 'paid', JSON.stringify(reopened));
      assert.equal(generated(QUESTION), 1);
      assert.equal(reopened.payment?.depositAtomic, String(DEPOSIT));
      assert.equal(reopened.payment?.cumulativeAtomic, String(CHARGE));
      assert.equal(host.chain.sent().length, sent + 2);
      const [row] = await buyer.pool();
      assert.equal(row?.stored?.snapshot.state, 'open');
      assert.notEqual(row?.stored?.snapshot.channelId, channelId);
      assert.equal(row?.uncertain, false);
      assert.equal(await buyer.balance(), funded - 2n * CHARGE - DEPOSIT);
      const shares = settlementShares(
        String(2n * CHARGE),
        opened!.terms.protocolFeeBps,
      );
      assert.equal(
        await host.chain.balance(seller.role.payTo!),
        BigInt(shares.sellerAtomic),
      );
      assert.equal(host.externalBlocked(), false);

      assert.ok(
        elapsedMs < ANSWER_MS,
        `the answer took ${Math.round(elapsedMs)} ms: ${JSON.stringify(reopened)}`,
      );
    } finally {
      await host.close();
    }
  },
);
