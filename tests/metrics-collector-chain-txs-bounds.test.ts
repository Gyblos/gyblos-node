import assert from 'node:assert/strict';
import test from 'node:test';

import { DEVNET_USDC } from '@gyblos/config/network';
import { base58Encode } from '@gyblos/metrics-collector/chain/base58';
import type { ChainTxPage } from '@gyblos/metrics-collector/stats-chain-txs';

import type { D1LogEntry } from './support/d1-sqlite';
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

const SELLER = base58Encode(new Uint8Array(32).fill(7));

function cursorFixture() {
  const database = createCollectorD1();
  for (const address of ['G', 'H', 'N'])
    channel(database, address, {
      mint: DEVNET_USDC,
      ...(address === 'N' ? { gyblos: 0 } : {}),
    });
  database.raw
    .prepare(
      'UPDATE collector_chain_channels SET recipients_json = ? WHERE channel = ?',
    )
    .run(JSON.stringify([{ owner: SELLER, bps: 10_000 }]), 'G');
  const at = Date.UTC(2026, 10, 10);
  const add = (
    label: string,
    slot: number,
    kind: string,
    address: string,
    amounts: { amount?: string; cumulative?: string } = {},
    failed = 0,
  ) => {
    tx(database, sig(label), at + slot * 1000, 1, { slot, failed });
    instruction(database, sig(label), 0, kind, address, amounts);
  };
  add('Ab', 10, 'open', 'G', { amount: '1000' });
  add('N1', 15, 'open', 'N', { amount: '999' });
  add('S1', 20, 'settle', 'G', { cumulative: '400' });
  add('H1', 25, 'open', 'H', { amount: '5' });
  add('S2', 30, 'settle', 'G', { cumulative: '900' });
  add('S3', 30, 'settle', 'G', { cumulative: '950' });
  add('F1', 35, 'open', 'G', { amount: '7' }, 1);
  add('Sea', 50, 'settle_and_seal', 'G', { cumulative: '1200' });
  return database;
}

function cursorSlotParam(statement: Pick<D1LogEntry, 'sql' | 'params'>) {
  const match = /"collector_chain_txs"\s*\.\s*"slot"\s*<=\s*\?/.exec(
    statement.sql,
  );
  if (!match) return undefined;
  const placeholders = statement.sql.slice(0, match.index).match(/\?/g) ?? [];
  return statement.params[placeholders.length];
}

void test('a cursor page bounds its instruction read by the cursor slot and returns the same rows', async () => {
  const database = cursorFixture();
  const { app } = collector(database);
  const cases = [
    { before: `60-${sig('Top')}-0`, slot: 60, offset: 0, length: 2 },
    { before: `50-${sig('Sea')}-0`, slot: 50, offset: 1, length: 2 },
    { before: `30-${sig('S3')}-0`, slot: 30, offset: 2, length: 3 },
    { before: `30-${sig('S2')}-0`, slot: 30, offset: 3, length: 2 },
    { before: `25-${sig('H1')}-1`, slot: 25, offset: 3, length: 2 },
    { before: `10-${sig('Ab')}-0`, slot: 10, offset: 6, length: 0 },
    { before: `0-${sig('Ab')}-0`, slot: 0, offset: 6, length: 0 },
  ];
  for (const item of cases) {
    const reference = await get(app, '?limit=50');
    const expected = reference.body.transactions.slice(
      item.offset,
      item.offset + item.length,
    );
    database.log.length = 0;
    const { status, body } = await get(
      app,
      `?before=${item.before}&limit=${item.length || 2}`,
    );
    assert.equal(status, 200, item.before);
    assert.equal(database.log.length, 1, item.before);
    const statement = database.log[0]!;
    assert.match(
      statement.sql,
      /"collector_chain_txs"\s*\.\s*"slot"\s*<=\s*\?/,
      `${item.before}: the page read carries no cursor slot bound`,
    );
    assert.equal(cursorSlotParam(statement), item.slot, item.before);
    assert.deepEqual(body.transactions, expected, item.before);
    const last = expected.at(-1);
    assert.equal(
      body.next,
      last && reference.body.transactions.length > item.offset + item.length
        ? `${last.slot}-${last.signature}-${last.instructionIndex}`
        : null,
      item.before,
    );
  }
  const filtered = await get(app, `?limit=50&recipient=${SELLER}`);
  database.log.length = 0;
  const scoped = await get(
    app,
    `?before=50-${sig('Sea')}-0&limit=3&recipient=${SELLER}`,
  );
  assert.match(
    database.log[0]!.sql,
    /"collector_chain_txs"\s*\.\s*"slot"\s*<=\s*\?/,
    'recipient page: the page read carries no cursor slot bound',
  );
  assert.equal(cursorSlotParam(database.log[0]!), 50);
  assert.deepEqual(
    scoped.body.transactions,
    filtered.body.transactions.slice(1, 4),
  );
  const last = scoped.body.transactions.at(-1)!;
  assert.equal(
    scoped.body.next,
    `${last.slot}-${last.signature}-${last.instructionIndex}`,
  );
});

void test('a cursor walk over the fixture returns every row once with the slot bound on each page', async () => {
  const database = cursorFixture();
  const { app } = collector(database);
  const reference = await get(app, '?limit=50');
  const walked: ChainTxPage['transactions'] = [];
  let query = '?limit=2';
  for (;;) {
    database.log.length = 0;
    const { status, body } = await get(app, query);
    assert.equal(status, 200, query);
    if (query.includes('before=')) {
      assert.match(
        database.log[0]!.sql,
        /"collector_chain_txs"\s*\.\s*"slot"\s*<=\s*\?/,
        `${query}: the page read carries no cursor slot bound`,
      );
      assert.equal(
        cursorSlotParam(database.log[0]!),
        Number(query.split('before=')[1]!.split('-')[0]),
        query,
      );
    }
    assert.deepEqual(
      body.transactions,
      reference.body.transactions.slice(walked.length, walked.length + 2),
      query,
    );
    walked.push(...body.transactions);
    if (!body.next) break;
    query = `?before=${body.next}&limit=2`;
  }
  assert.deepEqual(walked, reference.body.transactions);
});
