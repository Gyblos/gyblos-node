import assert from 'node:assert/strict';
import test from 'node:test';

import { DEVNET_USDC } from '@gyblos/config/network';
import { base58Encode } from '@gyblos/metrics-collector/chain/base58';
import { CHAIN_INSTRUCTIONS as K } from '@gyblos/metrics-collector/constants';
import type { ChainTx } from '@gyblos/metrics-collector/stats-chain-txs';

import { explainD1Statement } from './support/d1-sqlite';
import {
  channel,
  delta,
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

const address = (fill: number) => base58Encode(new Uint8Array(32).fill(fill));
const SELLER = address(7);
const OTHER = address(9);
const A = address(21);
const B = address(22);
const HOUR = 3_600_000;
const T = Date.UTC(2026, 10, 10);

function seeded() {
  const database = createCollectorD1();
  for (const [name, seller] of [
    [A, SELLER],
    [B, OTHER],
  ] as const) {
    channel(database, name, { mint: DEVNET_USDC });
    database.raw
      .prepare(
        'UPDATE collector_chain_channels SET recipients_json = ? WHERE channel = ?',
      )
      .run(JSON.stringify([{ owner: seller, bps: 10_000 }]), name);
  }
  const add = (
    label: string,
    slot: number,
    at: number,
    rows: [string, string, { amount?: string; cumulative?: string }?][],
  ) => {
    tx(database, sig(label), at, 1, { slot });
    rows.forEach(([kind, name, amounts], index) =>
      instruction(database, sig(label), index, kind, name, amounts ?? {}),
    );
  };
  add('Ca', 10, T, [[K.OPEN, A, { amount: '1000' }]]);
  add('Cb', 20, T + 1000, [[K.OPEN, B, { amount: '1000' }]]);
  add('Da', 30, T + HOUR - 1, [[K.SETTLE, A, { cumulative: '300' }]]);
  add('Ea', 40, T + HOUR, [[K.SETTLE, A, { cumulative: '700' }]]);
  add('Eb', 41, T + HOUR, [[K.SETTLE, B, { cumulative: '250' }]]);
  add('Na', 50, T + HOUR, [[K.TOP_UP, A, { amount: '500' }]]);
  add('Pay', 60, T + 2 * HOUR, [
    [K.SETTLE_AND_SEAL, A, { cumulative: '1200' }],
    [K.DISTRIBUTE, A],
    [K.DISTRIBUTE, B],
  ]);
  add('Rb', 70, T + 3 * HOUR, [[K.REQUEST_CLOSE, B]]);
  delta(database, sig('Pay'), A, '-1200');
  delta(database, sig('Pay'), B, '-250');
  delta(database, sig('Pay'), SELLER, '1200');
  delta(database, sig('Pay'), OTHER, '250');
  database.raw
    .prepare('UPDATE collector_chain_txs SET block_time = NULL WHERE slot = 50')
    .run();
  return database;
}

type App = ReturnType<typeof collector>['app'];

async function answer(app: App, parts: string[]) {
  const query = `?${parts.filter(Boolean).join('&')}`;
  const { status, cache, body } = await get(app, query);
  assert.equal(status, 200, query);
  assert.equal(cache, 'public, max-age=300', query);
  return body;
}

async function assertRows(app: App, filter: string, expected: ChainTx[]) {
  const whole = await answer(app, ['limit=50', filter]);
  assert.deepEqual(whole.transactions, expected, filter);
  const byCursor: ChainTx[] = [];
  let before = '';
  for (;;) {
    const page = await answer(app, [before, 'limit=2', filter]);
    byCursor.push(...page.transactions);
    if (!page.next) break;
    before = `before=${page.next}`;
  }
  assert.deepEqual(byCursor, expected, filter);
  const byNumber: ChainTx[] = [];
  const pages = Math.max(1, Math.ceil(expected.length / 2));
  for (let page = 1; page <= pages; page += 1) {
    const body = await answer(app, ['limit=2', filter, `page=${page}`]);
    assert.deepEqual([body.total, body.page], [expected.length, page], filter);
    byNumber.push(...body.transactions);
  }
  assert.deepEqual(byNumber, expected, filter);
}

void test('start lists only operations at or after that hour, with the figures of the full list', async () => {
  const { app } = collector(seeded());
  const { transactions } = await answer(app, [`start=${T + HOUR}`]);
  assert.deepEqual(summary(transactions), [
    [sig('Rb'), 0, K.REQUEST_CLOSE, B, null],
    [sig('Pay'), 2, K.DISTRIBUTE, B, null],
    [sig('Pay'), 1, K.DISTRIBUTE, A, '0'],
    [sig('Pay'), 0, K.SETTLE_AND_SEAL, A, '500'],
    [sig('Eb'), 0, K.SETTLE, B, '250'],
    [sig('Ea'), 0, K.SETTLE, A, '400'],
  ]);
  assert.deepEqual(
    transactions.map((row) => row.batched),
    [false, true, false, false, false, false],
  );
});

void test('start combines with recipient, channel and kind in every page mode', async () => {
  const { app } = collector(seeded());
  for (const start of [
    0,
    T,
    T + HOUR,
    T + 2 * HOUR,
    T + 3 * HOUR,
    T + 4 * HOUR,
  ])
    for (const recipient of ['', `recipient=${OTHER}`])
      for (const name of ['', `channel=${A}`, `channel=${B}`])
        for (const kind of ['', 'kind=settled', 'kind=payout']) {
          const scope = [recipient, name, kind].filter(Boolean);
          const all = await answer(app, ['limit=50', ...scope]);
          await assertRows(
            app,
            [...scope, `start=${start}`].join('&'),
            all.transactions.filter(
              (row) => row.blockTime !== null && row.blockTime >= start,
            ),
          );
        }
});

void test('a row without a block time is listed without start and left out with any start', async () => {
  const { app } = collector(seeded());
  const kept = await answer(app, ['page=1']);
  assert.equal(kept.total, 10);
  assert.ok(kept.transactions.some((row) => row.signature === sig('Na')));
  const zero = await answer(app, ['start=0', 'page=1']);
  assert.equal(zero.total, 9);
  assert.ok(zero.transactions.every((row) => row.blockTime !== null));
});

void test('a start page walks the slots newest first and its count reads the block time index', async () => {
  const database = seeded();
  const { app } = collector(database);
  const firstRead = (index: number) =>
    explainD1Statement(database, database.log[index]!)
      .map((row) => row.detail)
      .find((step) => step.includes('collector_chain_'))!;
  database.log.length = 0;
  await answer(app, ['limit=2', `start=${T}`]);
  assert.equal(database.log.length, 1);
  assert.match(firstRead(0), /collector_chain_txs_by_slot/);
  database.log.length = 0;
  await answer(app, ['limit=2', `start=${T}`, 'page=1']);
  assert.equal(database.log.length, 2);
  assert.match(firstRead(0), /collector_chain_txs_by_time \(block_time>\?\)/);
  assert.match(firstRead(1), /collector_chain_txs_by_slot/);
});

void test('a malformed, repeated or misplaced start answers 400 INVALID_QUERY uncached', async () => {
  const { app } = collector(seeded());
  for (const query of [
    '?start=',
    '?start=abc',
    '?start=-3600000',
    '?start=+3600000',
    '?start=03600000',
    '?start=00',
    '?start=3600000.0',
    '?start=3.6e6',
    '?start=0x36ee80',
    '?start=3600',
    `?start=${T + 1}`,
    `?start=${T + HOUR - 1000}`,
    '?start=9007199254742400000',
    '?start=%30',
    `?start=${T}&start=${T}`,
    `?start=${T}&kind=payout`,
    `?start=${T}&channel=${A}`,
    `?start=${T}&recipient=${SELLER}`,
    `?start=${T}&limit=4`,
    `?start=${T}&before=30-${sig('Da')}-0`,
    `?page=1&start=${T}`,
    `?start=${T}&end=${T + HOUR}`,
  ]) {
    const { status, cache, body } = await get(app, query);
    assert.equal(status, 400, query);
    assert.equal(cache, 'no-store', query);
    assert.deepEqual(body, { error: 'INVALID_QUERY' }, query);
  }
});
