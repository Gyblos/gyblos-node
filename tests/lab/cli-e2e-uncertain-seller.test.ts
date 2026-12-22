import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  answeredBy,
  CUT_MOMENTS,
  cuttingSeller,
  killBeforeChannelRecord,
  killDuringAnswer,
  sellerChoice,
  sellerRow,
} from '../support/cli-e2e-cut-answer';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const DEPOSIT = 1_000_000n;
const CUT = 'synthetic question cut short';
const OPTIONS = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.caseMs,
};
const DESKTOP = { desktopChosenPrices: true };

for (const moment of Object.values(CUT_MOMENTS))
  void test(
    `a buyer killed at the ${moment} of a paid answer asks other sellers at once, free and paid, and the same seller again without doing anything`,
    OPTIONS,
    async () => {
      const host = await cliE2eHost();
      try {
        const first = await cuttingSeller(host);
        const second = await host.seller();
        const free = await host.seller(CLI_E2E_OFFERS.FREE);
        const buyer = await host.buyer(
          [first, second, free],
          () => {},
          DESKTOP,
        );
        const funded = await buyer.balance();
        await buyer.start();
        const before = await buyer.ask('synthetic before', sellerChoice(first));
        assert.equal(before.execution, 'paid', JSON.stringify(before));
        await killDuringAnswer(buyer, [first], moment, CUT);

        await buyer.start();
        const [paid, unpaid] = await Promise.all([
          buyer.ask('synthetic other paid', sellerChoice(second)),
          buyer.ask('synthetic other free'),
        ]);
        assert.equal(paid.execution, 'paid', JSON.stringify(paid));
        assert.equal(unpaid.execution, 'free', JSON.stringify(unpaid));
        assert.equal(await buyer.balance(), funded - 2n * DEPOSIT);

        const again = await answeredBy(buyer, first, 'synthetic again');
        assert.equal(again.execution, 'paid', JSON.stringify(again));
        const row = await sellerRow(buyer, first);
        assert.equal(row?.uncertain, false);
        assert.equal(first.asked(CUT), 1);
        assert.equal(await buyer.balance(), funded - 2n * DEPOSIT);
        assert.equal((await buyer.pool()).length, 2);
        assert.equal(host.externalBlocked(), false);
      } finally {
        await host.close();
      }
    },
  );

void test(
  'with the seller of the cut answer off, automatic questions use another seller, only a question for that seller waits, and it answers again once it is back',
  OPTIONS,
  async () => {
    const host = await cliE2eHost();
    try {
      const first = await cuttingSeller(host);
      const second = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.MID);
      const buyer = await host.buyer([first, second], () => {}, DESKTOP);
      const funded = await buyer.balance();
      await buyer.start();
      const before = await buyer.ask('synthetic before', sellerChoice(first));
      assert.equal(before.execution, 'paid', JSON.stringify(before));
      await killDuringAnswer(buyer, [first], CUT_MOMENTS.HALF, CUT);
      await first.current().stop('SIGKILL');

      await buyer.start();
      const automatic = await buyer.ask('synthetic automatic');
      assert.equal(automatic.execution, 'paid', JSON.stringify(automatic));
      assert.equal(second.generations(), 1);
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
  'a buyer killed during several paid answers asks a third seller at once and then every seller again',
  OPTIONS,
  async () => {
    const host = await cliE2eHost();
    try {
      const first = await cuttingSeller(host);
      const second = await cuttingSeller(host);
      const third = await host.seller();
      const buyer = await host.buyer([first, second, third], () => {}, DESKTOP);
      const funded = await buyer.balance();
      await buyer.start();
      await killDuringAnswer(buyer, [first, second], CUT_MOMENTS.HALF, CUT);
      assert.deepEqual(
        (await buyer.pool()).map((entry) => entry.uncertain),
        [true, true],
      );

      await buyer.start();
      const other = await buyer.ask('synthetic other', sellerChoice(third));
      assert.equal(other.execution, 'paid', JSON.stringify(other));
      const replies = await Promise.all(
        [first, second].map((seller) =>
          answeredBy(buyer, seller, 'synthetic again'),
        ),
      );
      assert.deepEqual(
        replies.map((reply) => reply.execution),
        ['paid', 'paid'],
        JSON.stringify(replies),
      );
      for (const seller of [first, second]) assert.equal(seller.asked(CUT), 1);
      assert.equal(await buyer.balance(), funded - 3n * DEPOSIT);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

for (const withdrawn of [false, true])
  void test(
    `a buyer killed before its used channel records the question${withdrawn ? ', then withdrawn,' : ''} asks other sellers at once and the same seller within a minute and a half`,
    OPTIONS,
    async () => {
      const host = await cliE2eHost();
      try {
        const first = await cuttingSeller(host);
        const second = await host.seller();
        const free = await host.seller(CLI_E2E_OFFERS.FREE);
        const buyer = await host.buyer(
          [first, second, free],
          () => {},
          DESKTOP,
        );
        await buyer.start();
        const before = await buyer.ask('synthetic before', sellerChoice(first));
        assert.equal(before.execution, 'paid', JSON.stringify(before));
        await killBeforeChannelRecord(buyer, first);
        assert.equal((await sellerRow(buyer, first))?.uncertain, true);
        if (withdrawn) {
          const withdraw = await buyer.run(['buyer', 'withdraw', '--yes']);
          assert.ok([0, 2].includes(withdraw.code ?? -1), withdraw.stderr);
        }

        await buyer.start();
        const [paid, unpaid] = await Promise.all([
          buyer.ask('synthetic other paid', sellerChoice(second)),
          buyer.ask('synthetic other free'),
        ]);
        assert.equal(paid.execution, 'paid', JSON.stringify(paid));
        assert.equal(unpaid.execution, 'free', JSON.stringify(unpaid));
        const again = await answeredBy(buyer, first, 'synthetic again');
        assert.equal(again.execution, 'paid', JSON.stringify(again));
        assert.equal((await sellerRow(buyer, first))?.uncertain, false);
        assert.equal(first.generations(), 2);
        assert.equal(host.externalBlocked(), false);
      } finally {
        await host.close();
      }
    },
  );
