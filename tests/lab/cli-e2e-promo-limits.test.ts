import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eListed } from '../support/cli-e2e-listed';
import {
  mintPromo,
  PROMO_HALF_CHARGE,
  PROMO_LISTED_CHARGE,
  promoAnswer,
  promoCharge,
  promoPaid,
  redeemedPromos,
  roomyPrices,
  savePromo,
} from '../support/cli-e2e-promo';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const NATIVE_CASE = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.caseMs,
};
const DAY_MS = 86_400_000;
const ONLY_HALF_FITS = '0.003';
const BUYER_READS = [
  ['logs', '--role', 'buyer', '--json'],
  ['logs', '--role', 'buyer'],
  ['doctor', '--json'],
  ['buyer', 'sellers', '--json'],
  ['buyer', 'channels', '--json'],
];

async function filesWith(root: string, text: string) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const paths = entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
  const found = await Promise.all(
    paths.map(async (path) =>
      (await readFile(path)).includes(text) ? [path] : [],
    ),
  );
  return found.flat();
}

void test(
  'a paid question ignores the code of another seller, and pays the listed price once its own code expired',
  NATIVE_CASE,
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.HIGH,
      );
      const other = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.HIGH);
      const foreign = await mintPromo(other, 5000, 7);
      const day = await mintPromo(seller, 5000, 1);
      const buyer = await host.buyer([seller], roomyPrices);

      await savePromo(buyer, foreign);
      assert.deepEqual(await promoPaid(buyer), {
        charge: PROMO_LISTED_CHARGE,
        notices: [],
      });
      assert.deepEqual(await redeemedPromos(other), [[5000, 0]]);

      await host.advance(DAY_MS);
      await cliE2eListed(host, seller);
      const late = await host.buyer([seller], roomyPrices);
      await savePromo(late, day);
      assert.equal(await promoCharge(late), PROMO_LISTED_CHARGE);
      assert.deepEqual(await redeemedPromos(seller), [[5000, 0]]);
      assert.equal(seller.generations(), 2);
      assert.equal(other.generations(), 0);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a code another buyer already used pays the listed price only within the limits of this buyer, and no code is ever shown or written outside its setting',
  NATIVE_CASE,
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.HIGH,
      );
      const half = await mintPromo(seller, 5000, 7);
      const limited = async (usdc: string) => {
        const buyer = await host.buyer([seller], roomyPrices);
        await savePromo(buyer, half);
        const max = await buyer.run(['buyer', 'max', usdc]);
        assert.equal(max.code, 0, max.stderr);
        return buyer;
      };
      const first = await limited(ONLY_HALF_FITS);
      const paid = await promoAnswer(first);
      assert.equal(paid.reply.payment?.approvedAtomic, PROMO_HALF_CHARGE);
      const transactions = host.chain.sent().length;

      const second = await limited(ONLY_HALF_FITS);
      const balance = await second.balance();
      const refused = await promoAnswer(second);
      assert.deepEqual(refused.reply, {
        status: 503,
        error: PAID_EXECUTION_CODES.BUDGET_EXHAUSTED,
        neverSent: true,
      });
      assert.deepEqual(await second.pool(), []);
      assert.deepEqual(await second.balance(), balance);
      assert.equal(host.chain.sent().length, transactions);
      assert.equal(seller.generations(), 1);
      assert.deepEqual(await redeemedPromos(seller), [[5000, 1]]);

      const shown = await Promise.all(
        [first, second].flatMap((buyer) =>
          BUYER_READS.map(async (args) => {
            const { code, stdout, stderr } = await buyer.run(args);
            assert.equal(code, args[0] === 'doctor' ? 1 : 0, stderr);
            return stdout + stderr;
          }),
        ),
      );
      const stopped = await seller.current().stop();
      for (const text of [
        ...shown,
        paid.output,
        refused.output,
        stopped.stdout + stopped.stderr,
      ])
        assert.ok(!text.includes(half));
      for (const buyer of [first, second])
        assert.deepEqual(await filesWith(buyer.home.root, half), [
          buyer.configPath,
        ]);
      assert.deepEqual(await filesWith(seller.home.root, half), []);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
