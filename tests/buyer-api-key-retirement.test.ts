import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import {
  BUYER_API_KEYS,
  BUYER_KEY_CHARGE,
  BUYER_KEY_CODES,
} from '@gyblos/protocol/buyer-api-keys';

const scope = {
  network: 'synthetic-network',
  mint: '1'.repeat(32),
  payer: '2'.repeat(32),
};
const quote = (amount: string) => ({
  maxAtomic: amount,
  requestId: 'synthetic-request',
  requestDigest: 'a'.repeat(64),
  sellerNodeId: 'b'.repeat(64),
});
function storage(initial?: string) {
  let saved = initial;
  return {
    saved: () => saved,
    read: async () => saved,
    write: async (text: string) => {
      saved = text;
    },
  };
}
function record(id: string, limit: string, spent: string, revoked = false) {
  return {
    id,
    name: 'Synthetic key',
    limitAtomic: limit,
    spentAtomic: spent,
    settledAtomic: spent,
    approvedAtomic: '0',
    reservedAtomic: '0',
    revoked,
    digest: 'c'.repeat(64),
  };
}

void test('a settled revoked key retires into aggregate usage and frees capacity', async () => {
  const keys = await createBuyerApiKeys({ files: storage(), scope });
  const first = await keys.create('First synthetic', '100');
  const operation = keys.operation(first.id);
  await operation.reserve(quote('40'));
  await operation.complete('30', BUYER_KEY_CHARGE.APPROVED);
  for (let index = 0; index < BUYER_API_KEYS.MAX_KEYS - 1; index++)
    await keys.create('Synthetic ' + index, '1');
  await assert.rejects(
    keys.create('Overflow', '1'),
    new RegExp(BUYER_KEY_CODES.CAPACITY),
  );
  await keys.revoke(first.id);
  const retired = await keys.snapshot();
  assert.equal(retired.keys.length, BUYER_API_KEYS.MAX_KEYS - 1);
  assert.deepEqual(retired.retired, {
    count: 1,
    limitAtomic: '100',
    spentAtomic: '30',
    settledAtomic: '0',
    approvedAtomic: '30',
  });
  await keys.create('Replacement', '1');
  assert.equal((await keys.snapshot()).keys.length, BUYER_API_KEYS.MAX_KEYS);
  await keys.close();
});

void test('a revoked key with an unresolved reservation retires only after exact completion', async () => {
  const keys = await createBuyerApiKeys({ files: storage(), scope });
  const created = await keys.create('Interruptible', '100');
  const operation = keys.operation(created.id);
  await operation.reserve(quote('40'));
  await keys.revoke(created.id);
  let snapshot = await keys.snapshot();
  assert.equal(snapshot.keys.length, 1);
  assert.equal(snapshot.keys[0]?.id, created.id);
  assert.deepEqual(snapshot.retired, {
    count: 0,
    limitAtomic: '0',
    spentAtomic: '0',
    settledAtomic: '0',
    approvedAtomic: '0',
  });
  await operation.complete('30', BUYER_KEY_CHARGE.APPROVED);
  snapshot = await keys.snapshot();
  assert.equal(snapshot.keys.length, 0);
  assert.deepEqual(snapshot.retired, {
    count: 1,
    limitAtomic: '100',
    spentAtomic: '30',
    settledAtomic: '0',
    approvedAtomic: '30',
  });
  await keys.close();
});

void test('legacy ledgers migrate revoked settled keys and inconsistent aggregates fail closed', async () => {
  const legacy = storage(
    JSON.stringify({
      version: BUYER_API_KEYS.VERSION,
      scope,
      keys: [record('00000000-0000-4000-8000-000000000001', '100', '30', true)],
      pending: [],
    }),
  );
  const keys = await createBuyerApiKeys({ files: legacy, scope });
  const snapshot = await keys.snapshot();
  assert.equal(snapshot.keys.length, 0);
  assert.deepEqual(snapshot.retired, {
    count: 1,
    limitAtomic: '100',
    spentAtomic: '30',
    settledAtomic: '30',
    approvedAtomic: '0',
  });
  await keys.close();
  const tampered = storage(
    JSON.stringify({
      version: BUYER_API_KEYS.VERSION,
      scope,
      keys: [],
      pending: [],
      retired: {
        count: 1,
        limitAtomic: '100',
        spentAtomic: '30',
        settledAtomic: '0',
        approvedAtomic: '0',
      },
    }),
  );
  await assert.rejects(
    createBuyerApiKeys({ files: tampered, scope }),
    new RegExp(BUYER_KEY_CODES.REVIEW),
  );
});

void test('a ledger with an aggregate and a retirement-eligible key fails closed', async () => {
  const mixed = storage(
    JSON.stringify({
      version: BUYER_API_KEYS.VERSION,
      scope,
      keys: [record('00000000-0000-4000-8000-000000000001', '100', '30', true)],
      pending: [],
      retired: {
        count: 1,
        limitAtomic: '100',
        spentAtomic: '30',
        settledAtomic: '30',
        approvedAtomic: '0',
      },
    }),
  );
  await assert.rejects(
    createBuyerApiKeys({ files: mixed, scope }),
    new RegExp(BUYER_KEY_CODES.REVIEW),
  );
});

void test('a current ledger missing its retired aggregate fails closed', async () => {
  const files = storage();
  const keys = await createBuyerApiKeys({ files, scope });
  const created = await keys.create('Retired synthetic', '100');
  await keys.revoke(created.id);
  await keys.close();
  const saved = JSON.parse(files.saved() ?? '') as Record<string, unknown>;
  assert.ok('retired' in saved);
  delete saved.retired;
  await assert.rejects(
    createBuyerApiKeys({ files: storage(JSON.stringify(saved)), scope }),
    new RegExp(BUYER_KEY_CODES.REVIEW),
  );
});

void test('a retired key id is unauthorized consistently instead of reopening a tombstone', async () => {
  const files = storage();
  const keys = await createBuyerApiKeys({ files, scope });
  const created = await keys.create('Retired synthetic', '100');
  await keys.revoke(created.id);
  assert.equal((await keys.snapshot()).keys.length, 0);
  await assert.rejects(
    keys.revoke(created.id),
    new RegExp(BUYER_KEY_CODES.UNAUTHORIZED),
  );
  assert.throws(
    () => keys.operation(created.id),
    new RegExp(BUYER_KEY_CODES.UNAUTHORIZED),
  );
  await keys.close();
});
