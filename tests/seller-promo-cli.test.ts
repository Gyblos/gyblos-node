import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createKeyPairSignerFromBytes } from '@solana/kit';

import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { CONFIG_ASSET_LABELS } from '@gyblos/config/constants';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';
import {
  loadPromoRedemptions,
  readPromoRedemptions,
} from '@gyblos/node/promo-redemptions';
import { roleSigner } from '@gyblos/node/roles';
import {
  mintPromoBatch,
  PROMO_BATCH,
  PromoBatchError,
  readPromoBatches,
  summarizeBatches,
  type PromoBatch,
} from '@gyblos/node/seller-promo-batches';
import { P2P_ROLES, PROMO_CODE } from '@gyblos/protocol/constants';
import { parsePromoCodeToken } from '@gyblos/protocol/promo-code';

import { runCli } from '../apps/node/src/cli';
import { printTokens, promoCommand } from '../apps/node/src/cli-promo';
import { SELLER_PROMO_COMMANDS } from '../apps/node/src/constants';
import { sellerHome, writeRedemptions } from './support/seller-promo-home';

void test('minting writes nonces only and prints codes signed by the seller owner', async (t) => {
  const fixture = await sellerHome();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const before = Date.now();
  const { batch, tokens } = await mintPromoBatch(fixture.environment, {
    count: 3,
    discountBps: PROMO_CODE.maxDiscountBps,
    days: 7,
  });
  assert.equal(tokens.length, 3);
  assert.equal(batch.owner, fixture.owner);
  assert.equal(batch.expiresAt - batch.createdAt, 7 * PROMO_BATCH.MS_PER_DAY);
  assert.ok(batch.createdAt >= before);
  const seen = new Set<string>();
  for (const token of tokens) {
    const { payload } = parsePromoCodeToken(token);
    assert.equal(payload.owner, fixture.owner);
    assert.equal(payload.discountBps, PROMO_CODE.maxDiscountBps);
    assert.equal(payload.expiresAt, batch.expiresAt);
    seen.add(payload.nonce);
  }
  assert.equal(seen.size, 3);
  assert.deepEqual(new Set(batch.nonces), seen);
  const file = rolePathIn(
    fixture.environment,
    P2P_ROLES.SELLER,
    ROLE_FILES.sellerPromoBatches,
  );
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const stored = await readFile(file, 'utf8');
  assert.ok(!stored.includes(PROMO_CODE.prefix));
  assert.deepEqual(await readPromoBatches(fixture.environment), [batch]);
  const owner = await roleSigner(
    P2P_ROLES.SELLER,
    'owner',
    fixture.environment,
  );
  assert.equal(owner.address, fixture.owner);
});

void test('list counts the codes a buyer already redeemed', async (t) => {
  const fixture = await sellerHome();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const { batch } = await mintPromoBatch(fixture.environment, {
    count: 2,
    discountBps: 5000,
    days: 1,
  });
  assert.deepEqual(summarizeBatches([batch], {}), [{ batch, redeemed: 0 }]);
  const buyer = await writeRedemptions(fixture.environment, batch.nonces[0]!);
  assert.deepEqual(await readPromoRedemptions(fixture.environment), {
    [batch.nonces[0]!]: buyer,
  });
  assert.deepEqual(
    summarizeBatches(
      await readPromoBatches(fixture.environment),
      await readPromoRedemptions(fixture.environment),
    ),
    [{ batch, redeemed: 1 }],
  );
});

void test('minting refuses out-of-range options before touching the home', async (t) => {
  const fixture = await sellerHome();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  for (const options of [
    { count: 0, discountBps: 500, days: 1 },
    { count: 1, discountBps: 0, days: 1 },
    { count: 1, discountBps: PROMO_CODE.maxDiscountBps + 1, days: 1 },
    { count: 1, discountBps: 500, days: 0 },
    { count: PROMO_BATCH.MAX_COUNT + 1, discountBps: 500, days: 1 },
  ])
    await assert.rejects(
      mintPromoBatch(fixture.environment, options),
      PromoBatchError,
    );
  assert.deepEqual(await readPromoBatches(fixture.environment), []);
});

void test('a corrupt or foreign batch file fails closed instead of minting over it', async (t) => {
  const fixture = await sellerHome();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const file = rolePathIn(
    fixture.environment,
    P2P_ROLES.SELLER,
    ROLE_FILES.sellerPromoBatches,
  );
  const row = {
    id: 'aa',
    owner: fixture.owner,
    createdAt: 1,
    expiresAt: 2,
    discountBps: 500,
    nonces: ['ef'.repeat(PROMO_CODE.nonceBytes)],
  };
  const asBatch = (change: Record<string, unknown>) => ({
    version: PROMO_BATCH.VERSION,
    batches: [row, { ...row, ...change }],
  });
  const stored = [
    '{"version":1,"batches":[{"id":1}]}',
    JSON.stringify({ version: 2, batches: [row] }),
    JSON.stringify(asBatch({ discountBps: 0 })),
    JSON.stringify(asBatch({ discountBps: 10001 })),
    JSON.stringify(asBatch({ nonces: ['AB'] })),
    JSON.stringify(asBatch({ createdAt: -1 })),
    JSON.stringify(asBatch({ createdAt: Number.MAX_SAFE_INTEGER })),
    JSON.stringify(asBatch({ id: '' })),
    JSON.stringify(asBatch({ owner: 7 })),
  ].map((text) => `${text}\n`);
  for (const text of stored) {
    await writeFile(file, text, { mode: 0o600 });
    for (const read of [
      () => readPromoBatches(fixture.environment),
      async () =>
        await mintPromoBatch(fixture.environment, {
          count: 1,
          discountBps: 500,
          days: 1,
        }),
    ])
      await assert.rejects(read(), (error: unknown) => {
        assert.ok(error instanceof NodeError);
        assert.equal(error.code, NODE_ERROR_CODES.PROMO_BATCHES_UNAVAILABLE);
        return true;
      });
    assert.equal(await readFile(file, 'utf8'), text);
  }
});

void test('list counts only its own redemption keys', () => {
  const batch: PromoBatch = {
    id: 'aa',
    owner: '5F2P',
    createdAt: 1,
    expiresAt: 2,
    discountBps: 500,
    nonces: ['__proto__', 'constructor', 'toString'],
  };
  assert.deepEqual(
    summarizeBatches([batch], {}).map((summary) => summary.redeemed),
    [0],
  );
});

void test('mint never writes a batch its own reader refuses', async (t) => {
  const fixture = await sellerHome();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const realNow = Date.now;
  Date.now = () => 0;
  try {
    await assert.rejects(
      mintPromoBatch(fixture.environment, {
        count: 1,
        discountBps: 500,
        days: 1,
      }),
      (error: unknown) => {
        assert.ok(error instanceof NodeError);
        assert.equal(error.code, NODE_ERROR_CODES.PROMO_BATCHES_UNAVAILABLE);
        return true;
      },
    );
  } finally {
    Date.now = realNow;
  }
  assert.deepEqual(await readPromoBatches(fixture.environment), []);
});

void test('the seller CLI router runs promo against the environment it is given', async (t) => {
  const fixture = await sellerHome();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  await mintPromoBatch(fixture.environment, {
    count: 1,
    discountBps: PROMO_CODE.maxDiscountBps,
    days: 2,
  });
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(['seller', 'promo', 'list', '--json'], {
    env: fixture.environment,
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
  });
  assert.equal(code, 0, err.join(''));
  assert.equal(JSON.parse(out.join(''))[0].count, 1);
  out.length = 0;
  assert.equal(
    await promoCommand(['mint', '1', '5000', '1'], {
      env: fixture.environment,
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text),
    }),
    0,
    err.join(''),
  );
  assert.match(out.join(''), /^gyblos-promo-v1\./u);
  assert.throws(() => printTokens(['gyblos-promo-v1.x.y'], 9999));
});

void test('minting stops at a full batch file instead of dropping codes', async (t) => {
  const fixture = await sellerHome();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const full = Array.from({ length: PROMO_BATCH.MAX_BATCHES }, (_, index) => ({
    id: `${index}`,
    owner: fixture.owner,
    createdAt: 1,
    expiresAt: 2,
    discountBps: 500,
    nonces: [],
  }));
  await writeFile(
    rolePathIn(
      fixture.environment,
      P2P_ROLES.SELLER,
      ROLE_FILES.sellerPromoBatches,
    ),
    `${JSON.stringify({ version: PROMO_BATCH.VERSION, batches: full })}\n`,
    { mode: 0o600 },
  );
  assert.equal(
    (await readPromoBatches(fixture.environment)).length,
    PROMO_BATCH.MAX_BATCHES,
  );
  await assert.rejects(
    mintPromoBatch(fixture.environment, {
      count: 1,
      discountBps: 500,
      days: 1,
    }),
    (error: unknown) => {
      assert.ok(error instanceof NodeError);
      assert.equal(error.code, NODE_ERROR_CODES.PROMO_BATCHES_LIMIT_REACHED);
      return true;
    },
  );
  assert.equal(
    (await readPromoBatches(fixture.environment)).length,
    PROMO_BATCH.MAX_BATCHES,
  );
});

void test('minting stops before the batch file grows past its size cap', async (t) => {
  const fixture = await sellerHome();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const file = rolePathIn(
    fixture.environment,
    P2P_ROLES.SELLER,
    ROLE_FILES.sellerPromoBatches,
  );
  const nonce = 'ef'.repeat(PROMO_CODE.nonceBytes);
  const base = `{"version":1,"batches":[{"id":"ID","owner":"${fixture.owner}","createdAt":1,"expiresAt":2,"discountBps":500,"nonces":["${nonce}"]}]}\n`;
  const room =
    PROMO_BATCH.MAX_BYTES - 32 - Buffer.byteLength(base) + 'ID'.length;
  const stored = base.replace('ID', 'a'.repeat(room));
  assert.ok(Buffer.byteLength(stored) < PROMO_BATCH.MAX_BYTES);
  assert.ok(Buffer.byteLength(stored) > PROMO_BATCH.MAX_BYTES - 40);
  await writeFile(file, stored, { mode: 0o600 });
  assert.equal((await readPromoBatches(fixture.environment)).length, 1);
  await assert.rejects(
    mintPromoBatch(fixture.environment, {
      count: 1,
      discountBps: 500,
      days: 1,
    }),
    (error: unknown) => {
      assert.ok(error instanceof NodeError);
      assert.equal(error.code, NODE_ERROR_CODES.PROMO_BATCHES_LIMIT_REACHED);
      return true;
    },
  );
  assert.equal(await readFile(file, 'utf8'), stored);
});

void test('gyblos seller promo mints and lists through the command line', async (t) => {
  const fixture = await sellerHome();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const run = (...args: string[]) =>
    spawnSync(
      process.execPath,
      ['--import', 'tsx', 'apps/node/src/bin.ts', 'seller', 'promo', ...args],
      { env: { ...process.env, ...fixture.environment }, encoding: 'utf8' },
    );
  const minted = run(SELLER_PROMO_COMMANDS.MINT, '2', '10000', '30');
  assert.equal(minted.status, 0, minted.stderr);
  const tokens = minted.stdout.trim().split('\n');
  assert.equal(tokens.length, 2);
  const file = await readFile(
    rolePathIn(
      fixture.environment,
      P2P_ROLES.SELLER,
      ROLE_FILES.sellerPromoBatches,
    ),
    'utf8',
  );
  for (const token of tokens) {
    const { payload } = parsePromoCodeToken(token);
    assert.equal(payload.owner, fixture.owner);
    assert.equal(payload.discountBps, PROMO_CODE.maxDiscountBps);
    assert.ok(file.includes(payload.nonce));
    assert.ok(!file.includes(token));
  }
  const listed = run(SELLER_PROMO_COMMANDS.LIST);
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /100% off/u);
  assert.match(listed.stdout, /0\/2 redeemed/u);
  const [batch] = await readPromoBatches(fixture.environment);
  const json = run(SELLER_PROMO_COMMANDS.LIST, '--json');
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout), [
    {
      id: batch!.id,
      discountBps: PROMO_CODE.maxDiscountBps,
      createdAt: batch!.createdAt,
      expiresAt: batch!.expiresAt,
      count: 2,
      redeemed: 0,
    },
  ]);
  const batchesFile = rolePathIn(
    fixture.environment,
    P2P_ROLES.SELLER,
    ROLE_FILES.sellerPromoBatches,
  );
  const before = await stat(batchesFile);
  run(SELLER_PROMO_COMMANDS.LIST);
  const after = await stat(batchesFile);
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeMs, before.mtimeMs);
  const said: string[] = [];
  const printed: string[] = [];
  const call = (args: string[]) =>
    promoCommand(args, {
      env: fixture.environment,
      stdout: (text) => printed.push(text),
      stderr: (text) => said.push(text),
    });
  for (const args of [
    [SELLER_PROMO_COMMANDS.MINT, '2', '10000'],
    [SELLER_PROMO_COMMANDS.LIST, 'extra'],
    ['bogus'],
    [],
  ]) {
    said.length = 0;
    printed.length = 0;
    assert.equal(await call(args), 1, args.join(' '));
    assert.deepEqual(printed, []);
    assert.ok(said.length > 0);
  }
  await rm(batchesFile);
  printed.length = 0;
  assert.equal(await call([SELLER_PROMO_COMMANDS.LIST]), 0);
  assert.deepEqual(printed, ['No promo codes minted.\n']);
  printed.length = 0;
  assert.equal(await call([SELLER_PROMO_COMMANDS.LIST, '--json']), 0);
  assert.deepEqual(JSON.parse(printed.join('')), []);
});
