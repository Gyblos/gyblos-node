import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { sellerChoice } from '../support/cli-e2e-cut-answer';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { paidReply } from '../support/cli-e2e-seller-failures';
import { CLI_E2E_SLOW, cliE2eSlow } from '../support/cli-e2e-slow';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const { deposit } = CLI_E2E_SLOW;

void test(
  'a question to a seller with an open channel is answered while the deposit of another seller is still returning',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const { LOW } = CLI_E2E_PRICES;
    const host = await cliE2eHost();
    try {
      const idle = await host.seller(CLI_E2E_OFFERS.PAID, LOW);
      const open = await host.seller(CLI_E2E_OFFERS.PAID, LOW);
      const fresh = await host.seller(CLI_E2E_OFFERS.PAID, LOW);
      const buyer = await host.buyer([idle, open, fresh], undefined, {
        desktopChosenPrices: true,
        usdcAtomic: deposit * 2n,
      });
      cliE2eSlow(host);
      await buyer.start();
      for (const seller of [idle, open]) {
        const opened = await buyer.ask(
          'synthetic question',
          sellerChoice(seller, LOW),
        );
        assert.equal(opened.execution, 'paid', paidReply(buyer, opened));
      }
      const before = host.chain.sent().length;
      const released = buyer.ask(
        'synthetic question that needs a deposit',
        sellerChoice(fresh, LOW),
      );
      let ended: string | undefined;
      released.then(
        (reply) => (ended = paidReply(buyer, reply)),
        (error: unknown) => (ended = String(error)),
      );
      await cliE2eUntil(
        async () => host.chain.sent().length > before || undefined,
        () => ended,
        'the deposit of the idle seller starts returning',
      );
      const closing = performance.now();
      const other = await buyer.ask(
        'synthetic question meanwhile',
        sellerChoice(open, LOW),
      );
      const waited = performance.now() - closing;
      assert.equal(other.execution, 'paid', paidReply(buyer, other));
      assert.ok(waited < CLI_E2E_SLOW.finalMs, `waited ${waited} ms`);
      const answered = await released;
      assert.equal(answered.execution, 'paid', paidReply(buyer, answered));
      assert.deepEqual(
        [idle, open, fresh].map((seller) => seller.generations()),
        [1, 2, 1],
      );
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
