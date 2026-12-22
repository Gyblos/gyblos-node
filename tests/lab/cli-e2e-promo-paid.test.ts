import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { BUYER_SELECTION } from '@gyblos/buyer/constants';
import { FILE_MODES } from '@gyblos/config';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import {
  mintPromo,
  PROMO_LISTED_CHARGE,
  PROMO_QUESTION,
  promoCharge,
  redeemedPromos,
  roomyPrices,
  savePromo,
} from '../support/cli-e2e-promo';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const HALF_CHARGE = '364';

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
      assert.equal(await promoCharge(first), PROMO_LISTED_CHARGE);
      await savePromo(first, half);
      const saved = await first.run(['buyer', 'code', half, '--json']);
      assert.deepEqual(JSON.parse(saved.stdout), {
        ok: true,
        version: 1,
        data: { command: 'code', promoCodeSet: true, removed: [] },
      });
      assert.equal(await promoCharge(first), HALF_CHARGE);
      assert.equal(await promoCharge(first), HALF_CHARGE);
      assert.deepEqual(await redeemedPromos(seller), [[5000, 1]]);

      const second = await host.buyer([seller], roomyPrices);
      await savePromo(second, half);
      assert.equal(await promoCharge(second), PROMO_LISTED_CHARGE);

      const off = await first.run(['buyer', 'code', 'off']);
      assert.deepEqual(
        [off.code, off.stdout],
        [0, 'Promo code removed. Restart the buyer to apply.\n'],
      );
      assert.doesNotMatch(
        await readFile(first.configPath, 'utf8'),
        /promo_code/,
      );
      assert.equal(await promoCharge(first), PROMO_LISTED_CHARGE);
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
      const path = seller.env.GYBLOS_CONFIG!;
      const config = await readFile(path, 'utf8');
      const gated = config.replace(
        'per_buyer_cap = 1000 }',
        'per_buyer_cap = 1000, promo_required = true }',
      );
      assert.notEqual(gated, config);
      await seller.current().stop();
      await writeFile(path, gated, { mode: FILE_MODES.privateFile });
      await seller.start();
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
