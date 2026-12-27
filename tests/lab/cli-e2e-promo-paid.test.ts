import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { BUYER_SELECTION } from '@gyblos/buyer/constants';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import {
  mintPromo,
  PROMO_HALF_CHARGE,
  PROMO_LISTED_CHARGE,
  PROMO_QUESTION,
  promoCharge,
  promoPaid,
  redeemedPromos,
  requirePromo,
  roomyPrices,
  savePromo,
} from '../support/cli-e2e-promo';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

void test(
  'a minted code halves the charge for its first buyer only, and off returns to the listed price',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.HIGH,
      );
      const half = await mintPromo(seller, 5000, 7);

      const first = await host.buyer([seller], roomyPrices);
      const seen = `Seller ${seller.role.nodeId}`;
      const lowered = `Your promo code lowered the price of this question. ${seen} charges 52.00 USDC input and 104.00 USDC output per million tokens for ${CLI_E2E_MODEL}, instead of its listed 104.00 and 208.00.`;
      const declined = `${seen} did not accept your promo code, so you paid its listed price for ${CLI_E2E_MODEL}: 104.00 USDC input and 208.00 USDC output per million tokens.`;
      assert.deepEqual(await promoPaid(first), {
        charge: PROMO_LISTED_CHARGE,
        notices: [],
      });
      await savePromo(first, half);
      const saved = await first.run(['buyer', 'code', half, '--json']);
      assert.deepEqual(JSON.parse(saved.stdout), {
        ok: true,
        version: 1,
        data: { command: 'code', promoCodeSet: true, removed: [] },
      });
      for (const _question of [1, 2])
        assert.deepEqual(await promoPaid(first), {
          charge: PROMO_HALF_CHARGE,
          notices: [lowered],
        });
      assert.deepEqual(await redeemedPromos(seller), [[5000, 1]]);

      const second = await host.buyer([seller], roomyPrices);
      await savePromo(second, half);
      assert.deepEqual(await promoPaid(second), {
        charge: PROMO_LISTED_CHARGE,
        notices: [declined],
      });

      const off = await first.run(['buyer', 'code', 'off']);
      assert.deepEqual(
        [off.code, off.stdout],
        [0, 'Promo code removed. Restart the buyer to apply.\n'],
      );
      assert.doesNotMatch(
        await readFile(first.configPath, 'utf8'),
        /promo_code/,
      );
      assert.deepEqual(await promoPaid(first), {
        charge: PROMO_LISTED_CHARGE,
        notices: [],
      });
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'buyer start: a free offer that asks for a code answers for free with a 100% code and refuses without one before anything is sent',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.FREE);
      await requirePromo(seller);
      const code = await mintPromo(seller, 10_000, 7);
      const buyer = await host.buyer([seller]);

      await buyer.start();
      const refused = await buyer.ask(PROMO_QUESTION);
      assert.equal((await buyer.current().stop()).code, 0);
      assert.equal(refused.neverSent, true, JSON.stringify(refused));
      assert.equal(seller.generations(), 0);

      await savePromo(buyer, code);
      await host.advance(BUYER_SELECTION.cooldownMs);
      const balance = await buyer.balance();
      assert.equal(await promoCharge(buyer), 'free');
      assert.equal(seller.generations(), 1);
      assert.deepEqual(await redeemedPromos(seller), [[10_000, 1]]);
      assert.deepEqual(await buyer.pool(), []);
      assert.deepEqual(await buyer.balance(), balance);
      assert.equal(host.chain.sent().length, 0);
    } finally {
      await host.close();
    }
  },
);
