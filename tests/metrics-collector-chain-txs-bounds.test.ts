import assert from 'node:assert/strict';
import test from 'node:test';

import { DEVNET_USDC } from '@gyblos/config/network';

import {
  channel,
  instruction,
  tx,
} from './support/metrics-collector-chain-rows';
import {
  collector,
  get,
  sig,
  summary,
} from './support/metrics-collector-chain-txs';
import { createCollectorD1 } from './support/metrics-collector-d1';

void test('a channel with thousands of settles still answers a page quickly and exactly', async () => {
  const database = createCollectorD1();
  channel(database, 'G', { mint: DEVNET_USDC });
  tx(database, sig('Open'), 1000, 1, { slot: 1 });
  instruction(database, sig('Open'), 0, 'open', 'G', { amount: '100000' });
  const settles = 4000;
  for (let i = 1; i <= settles; i += 1) {
    tx(database, sig(`S${i}`), 1000 + i, 1, { slot: 1 + i });
    instruction(database, sig(`S${i}`), 0, 'settle', 'G', {
      cumulative: String(i * 10),
    });
  }
  const { app } = collector(database);
  const started = performance.now();
  const { status, body } = await get(app, '?limit=50');
  const elapsed = performance.now() - started;
  assert.equal(status, 200);
  assert.equal(body.transactions.length, 50);
  assert.ok(body.transactions.every((row) => row.amountAtomic === '10'));
  assert.ok(elapsed < 3000, `${elapsed} ms`);
});

void test('a page without settles computes no settle increment for its channels', async () => {
  const database = createCollectorD1();
  let settleIncrements = 0;
  database.raw.function('min', (left, right) => {
    settleIncrements += 1;
    if (left === null || right === null) return null;
    if (typeof left !== 'number' || typeof right !== 'number')
      throw new TypeError('unexpected settle increment operand');
    return left <= right ? left : right;
  });
  channel(database, 'G', { mint: DEVNET_USDC });
  tx(database, sig('Open'), 1000, 1, { slot: 1 });
  instruction(database, sig('Open'), 0, 'open', 'G', { amount: '100000000' });
  database.raw.exec('BEGIN');
  for (let i = 1; i <= 40000; i += 1) {
    tx(database, sig(`S${i}`), 1000 + i, 1, { slot: 1 + i });
    instruction(database, sig(`S${i}`), 0, 'settle', 'G', {
      cumulative: String(i),
    });
  }
  tx(database, sig('TopUp1'), 41000, 1, { slot: 40002 });
  instruction(database, sig('TopUp1'), 0, 'top_up', 'G', { amount: '1000' });
  tx(database, sig('TopUp2'), 41001, 1, { slot: 40003 });
  instruction(database, sig('TopUp2'), 0, 'top_up', 'G', { amount: '1000' });
  database.raw.exec('COMMIT');
  const { app } = collector(database);
  const reads = async (query: string) => {
    settleIncrements = 0;
    database.log.length = 0;
    const answer = await get(app, query);
    return { ...answer, settleIncrements, statements: database.log.length };
  };
  const settles = await reads(`?before=40002-${sig('TopUp1')}-0&limit=2`);
  assert.deepEqual(
    settles.body.transactions.map((row) => row.amountAtomic),
    ['1', '1'],
  );
  assert.equal(settles.statements, 1);
  assert.ok(
    settles.settleIncrements >= 40000,
    `${settles.settleIncrements} settle increments`,
  );
  const page = await reads('?limit=1');
  assert.deepEqual(summary(page.body.transactions), [
    [sig('TopUp2'), 0, 'top_up', 'G', '1000'],
  ]);
  assert.equal(page.statements, 1);
  assert.equal(page.settleIncrements, 0, 'settle increments computed');
});
