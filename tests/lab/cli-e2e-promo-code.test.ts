import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import {
  BUYER_SELECTION,
  BUYER_SELECTION_CODES,
} from '@gyblos/buyer/constants';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eAskFree } from '../support/cli-e2e-free';
import {
  CLI_E2E_OFFERS,
  cliE2eHost,
  type CliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eListed } from '../support/cli-e2e-listed';
import { cliE2eStart } from '../support/cli-e2e-process';
import {
  mintPromo,
  PROMO_QUESTION,
  redeemedPromos,
  requirePromo,
  savePromo,
} from '../support/cli-e2e-promo';
import { CONTRACT_TEXT } from '../support/engine-contract';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const DAY_MS = 86_400_000;
const PAUSE_MS = 8 * BUYER_SELECTION.cooldownMs;
const REFUSED = [503, undefined, true, BUYER_SELECTION_CODES.NO_OFFER];
const ANSWERED = [200, CONTRACT_TEXT.join(''), undefined, undefined];

async function promoHost(host: CliE2eHost) {
  const seller = await host.seller(CLI_E2E_OFFERS.FREE);
  await requirePromo(seller);
  const day = await mintPromo(seller, 10_000, 1);
  const week = await mintPromo(seller, 10_000, 7);
  const buyer = await host.buyer([seller]);
  return {
    seller,
    day,
    week,
    buyer,
    balance: await buyer.balance(),
    later: async (ms: number) => {
      await host.advance(ms);
      await cliE2eListed(host, seller);
    },
    ask: (from = buyer) =>
      cliE2eAskFree(
        from,
        cliE2eStart(['buyer', 'free'], {
          cwd: from.home.root,
          env: from.env,
        }),
        PROMO_QUESTION,
      ),
  };
}

void test(
  'buyer free: an offer that asks for a code refuses no code, the code of another seller and an expired one, then answers a valid one',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const { seller, day, week, buyer, balance, later, ask } =
        await promoHost(host);
      const other = await host.seller(CLI_E2E_OFFERS.FREE);
      const foreign = await mintPromo(other, 10_000, 7);

      assert.deepEqual(await ask(), REFUSED);
      await savePromo(buyer, foreign);
      await later(PAUSE_MS);
      assert.deepEqual(await ask(), REFUSED);
      await savePromo(buyer, day);
      await later(DAY_MS);
      assert.deepEqual(await ask(), REFUSED);
      assert.equal(seller.generations(), 0);
      assert.deepEqual(await redeemedPromos(seller), [
        [10_000, 0],
        [10_000, 0],
      ]);

      await savePromo(buyer, week);
      await later(PAUSE_MS);
      assert.deepEqual(await ask(), ANSWERED);
      assert.deepEqual(await redeemedPromos(other), [[10_000, 0]]);
      assert.deepEqual(await buyer.pool(), []);
      assert.equal(await buyer.balance(), balance);
    } finally {
      await host.close();
    }
  },
);

void test(
  'buyer free: a refused buyer is answered once it saves a valid code, and only the first buyer of that code',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const { seller, week, buyer, balance, later, ask } =
        await promoHost(host);

      assert.deepEqual(await ask(), REFUSED);
      await savePromo(buyer, week);
      await later(PAUSE_MS);
      assert.deepEqual(await ask(), ANSWERED);
      const second = await host.buyer([seller]);
      await savePromo(second, week);
      assert.deepEqual(await ask(second), REFUSED);
      assert.deepEqual(await ask(), ANSWERED);
      const off = await buyer.run(['buyer', 'code', 'off']);
      assert.equal(off.code, 0, off.stderr);
      assert.deepEqual(await ask(), REFUSED);

      assert.equal(seller.generations(), 2);
      assert.deepEqual(
        (await redeemedPromos(seller)).map(([, redeemed]) => redeemed).sort(),
        [0, 1],
      );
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
