import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BUYER_PAYMENT_REVIEW } from '@gyblos/node/constants';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  answeredBy,
  CUT_MOMENTS,
  cuttingSeller,
  killDuringAnswer,
  sellerChoice,
  sellerRow,
} from '../support/cli-e2e-cut-answer';
import { CLI_E2E_OFFERS, cliE2eHost } from '../support/cli-e2e-host';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const DEPOSIT = 1_000_000n;
const CUT = 'synthetic question cut short';
const OPTIONS = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.caseMs,
};
const DESKTOP = { desktopChosenPrices: true };

void test(
  'with the seller of the cut answer off, free and paid questions use other sellers, only a question for that seller waits, and it answers again once it is back',
  OPTIONS,
  async () => {
    const host = await cliE2eHost();
    try {
      const first = await cuttingSeller(host);
      const second = await host.seller();
      const free = await host.seller(CLI_E2E_OFFERS.FREE);
      const buyer = await host.buyer([first, second, free], () => {}, DESKTOP);
      const funded = await buyer.balance();
      await buyer.start();
      const before = await buyer.ask('synthetic before', sellerChoice(first));
      assert.equal(before.execution, 'paid', JSON.stringify(before));
      await killDuringAnswer(buyer, [first], CUT_MOMENTS.HALF, CUT);
      await first.current().stop('SIGKILL');

      await buyer.start();
      await second.current().stop();
      const automatic = await buyer.ask('synthetic automatic');
      assert.equal(automatic.execution, 'free', JSON.stringify(automatic));
      await second.start();
      const paid = await buyer.ask('synthetic paid', sellerChoice(second));
      assert.equal(paid.execution, 'paid', JSON.stringify(paid));
      const held = await sellerRow(buyer, first);
      assert.equal(held?.uncertain, true);
      assert.equal(held.refundedAtomic, '0');
      const refused = await buyer.ask('synthetic pinned', sellerChoice(first));
      assert.equal(refused.neverSent, true, JSON.stringify(refused));
      assert.equal(refused.status, 503);
      assert.equal((await sellerRow(buyer, first))?.uncertain, true);

      await first.start();
      await cliE2eUntil(
        async () =>
          (await sellerRow(buyer, first))?.uncertain === false || undefined,
        () => buyer.current().finished()?.stderr,
        'the buyer to settle the doubt on its own',
        CLI_E2E.caseMs / 2,
      );
      const again = await answeredBy(buyer, first, 'synthetic again');
      assert.equal(again.execution, 'paid', JSON.stringify(again));
      assert.equal(first.asked(CUT), 1);
      assert.equal(await buyer.balance(), funded - 2n * DEPOSIT);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'with the seller of the cut answer off, two questions at once share the healthy seller without waiting for the one in doubt',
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
      await killDuringAnswer(buyer, [first], CUT_MOMENTS.HALF, CUT);
      await first.current().stop('SIGKILL');

      await buyer.start();
      const alone = await buyer.ask('synthetic alone');
      assert.equal(alone.status, 200, JSON.stringify(alone));
      const timed = async (question: string) => {
        const started = performance.now();
        const { status, error } = await buyer.ask(question);
        return { status, error, ms: performance.now() - started };
      };
      for (const pair of ['one', 'two', 'three']) {
        const answers = await Promise.all([
          timed(`synthetic ${pair} left`),
          timed(`synthetic ${pair} right`),
        ]);
        for (const { status, ms } of answers) {
          assert.equal(status, 200, JSON.stringify(answers));
          assert.ok(
            ms < BUYER_PAYMENT_REVIEW.deadlineMs,
            JSON.stringify(answers),
          );
        }
      }
      assert.equal((await sellerRow(buyer, first))?.uncertain, true);
      assert.equal(first.asked(CUT), 1);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
