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

void test('a page without settles reads no settle history of its channels', async () => {
  const database = createCollectorD1();
  let settleRowsRead = 0;
  database.raw.function('min', { deterministic: true }, (left, right) => {
    settleRowsRead += 1;
    if (left === null || right === null) return null;
    return Math.min(Number(left), Number(right));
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
  database.raw.exec('COMMIT');
  const { app } = collector(database);
  const reads = async (query: string) => {
    settleRowsRead = 0;
    database.log.length = 0;
    const answer = await get(app, query);
    return { ...answer, settleRowsRead, statements: database.log.length };
  };
  const newest = await reads('?limit=2');
  assert.deepEqual(
    newest.body.transactions.map((row) => row.amountAtomic),
    ['1', '1'],
  );
  assert.equal(newest.statements, 1);
  assert.ok(newest.settleRowsRead > 0, 'the probe sees settle history read');
  const deposits = await reads(`?before=2-${sig('S1')}-0`);
  assert.deepEqual(summary(deposits.body.transactions), [
    [sig('Open'), 0, 'open', 'G', '100000000'],
  ]);
  assert.equal(deposits.statements, 1);
  assert.equal(deposits.settleRowsRead, 0, 'settle rows read');
});
