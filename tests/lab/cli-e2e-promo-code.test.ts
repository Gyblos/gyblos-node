import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { BUYER_SELECTION } from '@gyblos/buyer/constants';
import { FILE_MODES } from '@gyblos/config';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eAskFree } from '../support/cli-e2e-free';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eListed } from '../support/cli-e2e-listed';
import { cliE2eStart } from '../support/cli-e2e-process';
import {
  mintPromo,
  PROMO_LISTED_CHARGE,
  PROMO_QUESTION,
  promoCharge,
  redeemedPromos,
  roomyPrices,
  savePromo,
} from '../support/cli-e2e-promo';
import { CONTRACT_TEXT } from '../support/engine-contract';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const DAY_MS = 86_400_000;

void test(
  'an expired code and a code of another seller are not used: the question costs the listed price',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.HIGH,
      );
      const other = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.HIGH);
      const code = await mintPromo(seller, 5000, 1);

      const elsewhere = await host.buyer([other], roomyPrices);
      await savePromo(elsewhere, code);
      assert.equal(await promoCharge(elsewhere), PROMO_LISTED_CHARGE);

      const late = await host.buyer([seller], roomyPrices);
      await savePromo(late, code);
      await host.advance(DAY_MS + 60_000);
      await cliE2eListed(host, seller);
      assert.equal(await promoCharge(late), PROMO_LISTED_CHARGE);
      assert.deepEqual(await redeemedPromos(seller), [[5000, 0]]);
      assert.deepEqual(host.chain.errors(), []);
    } finally {
      await host.close();
    }
  },
);

void test(
  'buyer free: an offer that asks for a code answers for free with a 100% code and refuses without one before anything is sent',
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
      const balance = await buyer.balance();
      const ask = () =>
        cliE2eAskFree(
          buyer,
          cliE2eStart(['buyer', 'free'], {
            cwd: buyer.home.root,
            env: buyer.env,
          }),
          PROMO_QUESTION,
        );

      assert.deepEqual(await ask(), [503, undefined, true]);
      assert.equal(seller.generations(), 0);

      await savePromo(buyer, code);
      await host.advance(BUYER_SELECTION.cooldownMs);
      assert.deepEqual(await ask(), [200, CONTRACT_TEXT.join(''), undefined]);
      assert.equal(seller.generations(), 1);
      assert.deepEqual(await redeemedPromos(seller), [[10_000, 1]]);
      assert.deepEqual(await buyer.pool(), []);
      assert.equal(await buyer.balance(), balance);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a value that is not a promo code is refused and the saved code stays',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.FREE);
      const buyer = await host.buyer([seller]);
      const minted = await seller.run([
        'seller',
        'promo',
        'mint',
        '2',
        '10000',
        '7',
      ]);
      assert.equal(minted.code, 0);
      assert.match(
        minted.stderr,
        /^Minted 2 code\(s\) at 100% off, valid until \S+\.\n$/,
      );
      const codes = minted.stdout.trimEnd().split('\n');
      assert.equal(codes.length, 2);
      const code = codes[0]!;
      const list = await seller.run(['seller', 'promo', 'list']);
      assert.equal(list.code, 0);
      assert.match(list.stdout, /100%/);
      for (const token of codes)
        assert.equal(list.stdout.includes(token), false);
      await savePromo(buyer, code);
      const saved = await readFile(buyer.configPath, 'utf8');
      for (const wrong of ['SAVE50', code.slice(0, -4), `${code}x`]) {
        const refused = await buyer.run(['buyer', 'code', wrong]);
        assert.deepEqual(
          [refused.code, refused.stdout, refused.stderr],
          [1, '', 'Invalid promo code.\n'],
        );
      }
      assert.equal(await readFile(buyer.configPath, 'utf8'), saved);
    } finally {
      await host.close();
    }
  },
);
