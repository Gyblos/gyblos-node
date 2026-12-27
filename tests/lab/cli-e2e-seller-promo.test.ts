import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { FILE_MODES, ROLE_FILES, rolePathIn } from '@gyblos/config';
import { PROMO_BATCH } from '@gyblos/node/seller-promo-batches';
import { P2P_ROLES, PROMO_CODE } from '@gyblos/protocol/constants';
import { verifyPromoCode } from '@gyblos/protocol/promo-code';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  cliE2eAccepted,
  cliE2eOneLine,
  cliE2eRefused,
} from '../support/cli-e2e-document';
import {
  cliE2eSellerAccount,
  type CliE2eSellerAccount,
} from '../support/cli-e2e-seller-account';

const CASE = { timeout: CLI_E2E.caseMs };
const MINT = ['seller', 'promo', 'mint'];
const LIST = ['seller', 'promo', 'list'];
const USAGE =
  /^Usage: gyblos seller promo mint <count> <discountBps> <days>\n {7}gyblos seller promo list \[--json\]\n/;

const batchesPath = (seller: CliE2eSellerAccount) =>
  rolePathIn(
    seller.home.environment,
    P2P_ROLES.SELLER,
    ROLE_FILES.sellerPromoBatches,
  );
const codes = (stdout: string) => stdout.trimEnd().split('\n');

void test(
  'seller promo mint prints each signed code once and list shows the batch without any code',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      const empty = await seller.run(['seller', 'promo', 'list']);
      assert.equal(empty.code, 0);
      assert.equal(empty.stdout, 'No promo codes minted.\n');
      assert.deepEqual(
        cliE2eAccepted(await seller.run([...LIST, '--json'])),
        [],
      );
      const before = Date.now();
      const minted = await seller.run([
        'seller',
        'promo',
        'mint',
        '3',
        '2500',
        '30',
      ]);
      assert.equal(minted.code, 0, minted.stderr);
      assert.match(
        minted.stderr,
        /^Minted 3 code\(s\) at 25% off, valid until \d{4}-\d{2}-\d{2}T[\d:.]+Z\.\n$/,
      );
      const tokens = codes(minted.stdout);
      assert.equal(new Set(tokens).size, 3);
      const { owner } = await seller.role();
      for (const token of tokens) {
        const payload = await verifyPromoCode(token, owner, before);
        assert.equal(payload.discountBps, 2500);
        const lifetime = 30 * PROMO_BATCH.MS_PER_DAY;
        assert.ok(payload.expiresAt >= before + lifetime);
        assert.ok(payload.expiresAt <= Date.now() + lifetime);
      }
      const listed = await seller.run(LIST);
      assert.equal(listed.code, 0, listed.stderr);
      assert.match(
        listed.stdout,
        /^[0-9a-f]{16} {2}25% off {2}minted \S+Z {2}expires \S+Z {2}0\/3 redeemed\n$/,
      );
      const rows = cliE2eAccepted(await seller.run([...LIST, '--json']));
      assert.ok(Array.isArray(rows));
      assert.equal(rows.length, 1);
      const saved = await readFile(batchesPath(seller), 'utf8');
      for (const token of tokens) {
        assert.ok(!listed.stdout.includes(token));
        assert.ok(!saved.includes(token));
      }
    } finally {
      await seller.close();
    }
  },
);

void test(
  'seller promo mint takes its largest values and refuses the next one, zero and anything that is not a whole number',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      const largest = await seller.run([
        ...MINT,
        String(PROMO_BATCH.MAX_COUNT),
        String(PROMO_CODE.maxDiscountBps),
        String(PROMO_BATCH.MAX_DAYS),
      ]);
      assert.equal(largest.code, 0, largest.stderr);
      assert.equal(codes(largest.stdout).length, PROMO_BATCH.MAX_COUNT);
      assert.match(largest.stderr, /^Minted 1000 code\(s\) at 100% off, /);
      const saved = await readFile(batchesPath(seller), 'utf8');
      for (const values of [
        [String(PROMO_BATCH.MAX_COUNT + 1), '100', '1'],
        ['1', String(PROMO_CODE.maxDiscountBps + 1), '1'],
        ['1', '100', String(PROMO_BATCH.MAX_DAYS + 1)],
        ['0', '100', '1'],
        ['1', '0', '1'],
        ['1', '100', '0'],
        ['-1', '100', '1'],
        ['1.5', '100', '1'],
        ['many', '100', '1'],
        ['', '100', '1'],
        ['1', '100'],
        ['1', '100', '1', 'extra'],
        [],
      ]) {
        const refused = await seller.run([...MINT, ...values]);
        assert.equal(refused.code, 1, values.join(' '));
        assert.equal(refused.stdout, '');
        assert.match(refused.stderr, USAGE);
      }
      assert.equal(await readFile(batchesPath(seller), 'utf8'), saved);
    } finally {
      await seller.close();
    }
  },
);

void test(
  'seller promo stops at its batch limit, never replaces a damaged record and explains an unknown command',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      assert.equal((await seller.run([...MINT, '1', '500', '1'])).code, 0);
      const path = batchesPath(seller);
      const batch = /"batches":\[(.*)\]\}\s*$/.exec(
        await readFile(path, 'utf8'),
      )?.[1];
      assert.ok(batch);
      const full = `{"version":${PROMO_BATCH.VERSION},"batches":[${Array.from({ length: PROMO_BATCH.MAX_BATCHES }, () => batch).join(',')}]}\n`;
      const mode = FILE_MODES.privateFile;
      await writeFile(path, full, { mode });
      const refused = await seller.run([...MINT, '1', '500', '1']);
      cliE2eOneLine(refused, /^PROMO_BATCHES_LIMIT_REACHED/);
      assert.equal(refused.stdout, '');
      assert.equal(await readFile(path, 'utf8'), full);
      await writeFile(path, '{', { mode });
      for (const args of [[...MINT, '1', '500', '1'], LIST]) {
        const damaged = await seller.run(args);
        cliE2eOneLine(damaged, /^PROMO_BATCHES_UNAVAILABLE/);
        assert.equal(damaged.stdout, '');
      }
      cliE2eRefused(await seller.run([...LIST, '--json']), {
        code: 'CLI_PRIVATE_FILE_UNREADABLE',
        detail: 'PROMO_BATCHES_UNAVAILABLE',
      });
      assert.equal(await readFile(path, 'utf8'), '{');
      for (const args of [
        ['seller', 'promo'],
        ['seller', 'promo', 'burn'],
        [...LIST, 'extra'],
        [...LIST, '--all'],
      ]) {
        const unknown = await seller.run(args);
        assert.equal(unknown.code, 1, args.join(' '));
        assert.match(unknown.stderr, USAGE);
        cliE2eRefused(await seller.run([...args, '--json']), {
          code: 'CLI_USAGE',
          detail: 'PROMO_BATCH_USAGE',
        });
      }
    } finally {
      await seller.close();
    }
  },
);
