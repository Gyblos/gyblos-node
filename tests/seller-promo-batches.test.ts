import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import test from 'node:test';

import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';
import {
  mintPromoBatch,
  PROMO_BATCH,
  readPromoBatches,
} from '@gyblos/node/seller-promo-batches';
import { P2P_ROLES, PROMO_CODE } from '@gyblos/protocol/constants';

import { sellerHome } from './support/seller-promo-home';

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
