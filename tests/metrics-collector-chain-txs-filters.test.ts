import assert from 'node:assert/strict';
import test from 'node:test';

import { DEVNET_GYBLOS_TREASURY, DEVNET_USDC } from '@gyblos/config/network';
import { base58Encode } from '@gyblos/metrics-collector/chain/base58';
import { CHAIN_INSTRUCTIONS as K } from '@gyblos/metrics-collector/constants';
import type { ChainTx } from '@gyblos/metrics-collector/stats-chain-txs';
import { cachedFetch } from '@gyblos/metrics-collector/worker';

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
  ORIGIN,
  sig,
  summary,
} from './support/metrics-collector-chain-txs';
import { createCollectorD1 } from './support/metrics-collector-d1';

const address = (fill: number) => base58Encode(new Uint8Array(32).fill(fill));
const SELLER = address(7);
const OTHER = address(9);
const BUYER = address(11);
const A = address(21);
const B = address(22);
const FOREIGN = address(23);
const GROUPS = {
  deposit: [K.OPEN, K.TOP_UP],
  settled: [K.SETTLE, K.SETTLE_AND_SEAL],
  payout: [K.DISTRIBUTE],
  reclaim: [K.RECLAIM],
};
const KINDS = Object.entries(GROUPS);

function seeded() {
  const database = createCollectorD1();
  for (const [name, seller, gyblos] of [
    [A, SELLER, 1],
    [B, OTHER, 1],
    [FOREIGN, SELLER, 0],
  ] as const) {
    channel(database, name, { payer: BUYER, mint: DEVNET_USDC, gyblos });
    database.raw
      .prepare(
        'UPDATE collector_chain_channels SET recipients_json = ? WHERE channel = ?',
      )
      .run(
        JSON.stringify([
          { owner: seller, bps: 9600 },
          { owner: DEVNET_GYBLOS_TREASURY, bps: 400 },
        ]),
        name,
      );
  }
  const at = Date.UTC(2026, 10, 10);
  const add = (
    label: string,
    slot: number,
    rows: [string, string, { amount?: string; cumulative?: string }?][],
    failed = 0,
  ) => {
    tx(database, sig(label), at + slot * 1000, 1, { slot, failed });
    rows.forEach(([kind, name, amounts], index) =>
      instruction(database, sig(label), index, kind, name, amounts ?? {}),
    );
  };
  add('Ca', 10, [[K.OPEN, A, { amount: '1000' }]]);
  add('Cb', 20, [[K.OPEN, B, { amount: '1000' }]]);
  add('Cc', 25, [[K.OPEN, FOREIGN, { amount: '1000' }]]);
  add('Da', 30, [[K.SETTLE, A, { cumulative: '300' }]]);
  add('Db', 40, [[K.SETTLE, B, { cumulative: '500' }]]);
  add('Ea', 50, [[K.TOP_UP, A, { amount: '500' }]]);
  add('Fa', 60, [[K.SETTLE, A, { cumulative: '700' }]]);
  add('Pay', 70, [
    [K.SETTLE_AND_SEAL, A, { cumulative: '1200' }],
    [K.DISTRIBUTE, A],
    [K.DISTRIBUTE, B],
  ]);
  add('Rb', 80, [[K.REQUEST_CLOSE, B]]);
  add('Mix', 90, [
    [K.DISTRIBUTE, A],
    [K.RECLAIM, B],
  ]);
  add('Ra', 95, [[K.RECLAIM, A]]);
  add('Xa', 99, [[K.OPEN, A, { amount: '7' }]], 1);
  for (const [label, owner, amount] of [
    ['Pay', A, '-600'],
    ['Pay', B, '-400'],
    ['Pay', SELLER, '576'],
    ['Pay', OTHER, '384'],
    ['Pay', DEVNET_GYBLOS_TREASURY, '40'],
    ['Mix', A, '-100'],
    ['Mix', B, '-200'],
    ['Mix', SELLER, '96'],
    ['Mix', DEVNET_GYBLOS_TREASURY, '4'],
    ['Mix', BUYER, '200'],
    ['Ra', A, '-50'],
    ['Ra', BUYER, '50'],
  ] as const)
    delta(database, sig(label), owner, amount);
  database.raw
    .prepare(
      'UPDATE collector_chain_instructions SET recipients_json = (SELECT c.recipients_json FROM collector_chain_channels c WHERE c.channel = collector_chain_instructions.channel) WHERE kind = ?',
    )
    .run(K.DISTRIBUTE);
  return database;
}

type App = ReturnType<typeof collector>['app'];

async function listed(app: App, query = '?limit=50') {
  const { status, cache, body } = await get(app, query);
  assert.equal(status, 200, query);
  assert.equal(cache, 'public, max-age=300', query);
  return body.transactions;
}

async function walked(app: App, filter: string) {
  const rows: ChainTx[] = [];
  let before = '';
  for (;;) {
    const { status, body } = await get(app, `?${before}limit=2&${filter}`);
    assert.equal(status, 200, filter);
    assert.ok(body.transactions.length <= 2, filter);
    rows.push(...body.transactions);
    if (!body.next) return rows;
    before = `before=${body.next}&`;
  }
}

async function numbered(app: App, filter: string, total: number) {
  const rows: ChainTx[] = [];
  for (let page = 1; page <= Math.max(1, Math.ceil(total / 2)); page += 1) {
    const { status, body } = await get(app, `?limit=2&${filter}&page=${page}`);
    assert.equal(status, 200, filter);
    assert.deepEqual([body.total, body.page], [total, page], filter);
    rows.push(...body.transactions);
  }
  return rows;
}

async function assertSameRows(app: App, filter: string, expected: ChainTx[]) {
  assert.deepEqual(await listed(app, `?limit=50&${filter}`), expected, filter);
  assert.deepEqual(await walked(app, filter), expected, filter);
  assert.deepEqual(
    await numbered(app, filter, expected.length),
    expected,
    filter,
  );
}

void test('channel lists only that payment channel with the figures of the full list', async () => {
  const { app } = collector(seeded());
  const all = await listed(app);
  const rows = await listed(app, `?channel=${B}`);
  assert.deepEqual(summary(rows), [
    [sig('Mix'), 1, K.RECLAIM, B, null],
    [sig('Rb'), 0, K.REQUEST_CLOSE, B, null],
    [sig('Pay'), 2, K.DISTRIBUTE, B, null],
    [sig('Db'), 0, K.SETTLE, B, '500'],
    [sig('Cb'), 0, K.OPEN, B, '1000'],
  ]);
  assert.deepEqual(
    rows.map((row) => [row.batched, row.split]),
    [
      [true, null],
      [false, null],
      [true, null],
      [false, null],
      [false, null],
    ],
  );
  for (const name of [A, B])
    await assertSameRows(
      app,
      `channel=${name}`,
      all.filter((row) => row.channel === name),
    );
});

void test('kind lists only the instructions of its group with the figures of the full list', async () => {
  const { app } = collector(seeded());
  const all = await listed(app);
  assert.deepEqual(summary(await listed(app, '?kind=settled')), [
    [sig('Pay'), 0, K.SETTLE_AND_SEAL, A, '500'],
    [sig('Fa'), 0, K.SETTLE, A, '400'],
    [sig('Db'), 0, K.SETTLE, B, '500'],
    [sig('Da'), 0, K.SETTLE, A, '300'],
  ]);
  const reclaims = await listed(app, '?kind=reclaim');
  assert.deepEqual(
    reclaims.map((row) => [row.channel, row.amountAtomic, row.batched]),
    [
      [A, '50', false],
      [B, null, true],
    ],
  );
  const payouts = await listed(app, '?kind=payout');
  assert.deepEqual(
    payouts.map((row) => [row.channel, row.batched, row.split]),
    [
      [
        A,
        false,
        {
          paidOut: '96',
          gyblosFees: '4',
          programTreasury: '0',
          refunded: '200',
          channels: 2,
          unclassified: '0',
        },
      ],
      [B, true, null],
      [
        A,
        false,
        {
          paidOut: '960',
          gyblosFees: '40',
          programTreasury: '0',
          refunded: '0',
          channels: 2,
          unclassified: '0',
        },
      ],
    ],
  );
  for (const [group, members] of KINDS)
    await assertSameRows(
      app,
      `kind=${group}`,
      all.filter((row) => members.some((member) => member === row.kind)),
    );
});

void test('channel, kind and recipient combine, in every page mode', async () => {
  const { app } = collector(seeded());
  for (const recipient of [null, SELLER, OTHER]) {
    const scope = recipient ? `recipient=${recipient}&` : '';
    const base = await listed(app, `?limit=50&${scope}`.replace(/&$/, ''));
    for (const [group, members] of KINDS) {
      const ofKind = base.filter((row) =>
        members.some((member) => member === row.kind),
      );
      await assertSameRows(app, `${scope}kind=${group}`, ofKind);
      for (const name of [A, B])
        await assertSameRows(
          app,
          `${scope}channel=${name}&kind=${group}`,
          ofKind.filter((row) => row.channel === name),
        );
    }
  }
});

void test('a valid channel the list does not hold answers an empty page', async () => {
  const { app } = collector(seeded());
  for (const name of [address(40), FOREIGN]) {
    const cursor = await get(app, `?channel=${name}`);
    assert.deepEqual(
      [cursor.status, cursor.body.transactions, cursor.body.next],
      [200, [], null],
    );
    const page = await get(app, `?channel=${name}&page=3`);
    assert.deepEqual(
      [page.status, page.body.total, page.body.page, page.body.transactions],
      [200, 0, 1, []],
    );
  }
});

void test('a malformed, repeated or misplaced channel or kind answers 400 INVALID_QUERY uncached', async () => {
  const { app } = collector(seeded());
  for (const query of [
    '?channel=',
    '?channel=abc',
    `?channel=${A.slice(0, -1)}0`,
    `?channel=1${A}`,
    `?channel=${base58Encode(new Uint8Array(31).fill(7))}`,
    `?channel=${base58Encode(new Uint8Array(33).fill(7))}`,
    `?channel=${A}&channel=${A}`,
    `?channel=%${A.charCodeAt(0).toString(16)}${A.slice(1)}`,
    `?channel=${A}&recipient=${SELLER}`,
    `?channel=${A}&limit=4`,
    `?channel=${A}&before=30-${sig('Da')}-0`,
    '?kind=',
    '?kind=open',
    '?kind=distribute',
    '?kind=Deposit',
    '?kind=deposit,payout',
    '?kind=constructor',
    '?kind=__proto__',
    '?kind=%64eposit',
    '?kind=deposit&kind=deposit',
    '?kind=deposit&kind=payout',
    `?kind=deposit&channel=${A}`,
    `?kind=deposit&recipient=${SELLER}`,
    '?kind=deposit&limit=4',
    '?page=1&kind=deposit',
    `?page=1&channel=${A}`,
    `?before=30-${sig('Da')}-0&kind=deposit&page=1`,
  ]) {
    const { status, cache, body } = await get(app, query);
    assert.equal(status, 400, query);
    assert.equal(cache, 'no-store', query);
    assert.deepEqual(body, { error: 'INVALID_QUERY' }, query);
  }
});

void test('a channel page is one read-only statement that reads the channel index', async () => {
  const database = seeded();
  const { app } = collector(database);
  database.log.length = 0;
  await listed(
    app,
    `?before=90-${sig('Mix')}-0&limit=2&channel=${A}&kind=settled`,
  );
  assert.equal(database.log.length, 1);
  const statement = database.log[0]!;
  assert.doesNotMatch(
    statement.sql,
    /\b(insert|update|delete|replace|upsert|create|drop|alter)\b/i,
  );
  assert.equal(statement.sql.match(/\blimit\b/gi)?.length, 1);
  assert.ok(!statement.sql.includes(A));
  const plan = explainD1Statement(database, statement).map((row) => row.detail);
  assert.deepEqual(
    plan.filter((step) => /^SCAN collector_/.test(step)),
    [],
  );
});

void test('a kind page walks the transactions newest first instead of scanning every instruction', async () => {
  const database = seeded();
  const { app } = collector(database);
  for (const [group] of KINDS)
    for (const before of ['', `before=90-${sig('Mix')}-0&`]) {
      const query = `?${before}limit=2&kind=${group}`;
      database.log.length = 0;
      await listed(app, query);
      assert.equal(database.log.length, 1, query);
      const plan = explainD1Statement(database, database.log[0]!).map(
        (row) => row.detail,
      );
      assert.match(
        plan.find((step) => step.includes('collector_chain_'))!,
        /^(SCAN|SEARCH) collector_chain_txs USING INDEX collector_chain_txs_by_slot/,
        query,
      );
      assert.deepEqual(
        plan.filter((step) => step.startsWith('SCAN collector_chain_ins')),
        [],
        query,
      );
    }
});

void test('answers of different filters never share an edge cache entry', async () => {
  const { app } = collector(seeded());
  const stored = new Map<string, Response>();
  const pending: Promise<unknown>[] = [];
  const cache = {
    match: (request: Request) =>
      Promise.resolve(stored.get(request.url)?.clone()),
    put: (request: Request, response: Response) => {
      stored.set(request.url, response);
      return Promise.resolve();
    },
  };
  const context = {
    waitUntil: (promise: Promise<unknown>) => void pending.push(promise),
  };
  const queries = [
    '',
    '?kind=deposit',
    '?kind=settled',
    `?channel=${A}`,
    `?channel=${B}`,
    `?channel=${A}&kind=settled`,
  ];
  for (let round = 0; round < 2; round += 1)
    for (const query of queries) {
      const answer = await cachedFetch(
        new Request(`${ORIGIN}/v1/stats/chain/txs${query}`),
        cache,
        context,
        (request) => app.request(request),
      );
      await Promise.all(pending);
      assert.deepEqual(await answer.json(), (await get(app, query)).body);
    }
  assert.equal(stored.size, queries.length);
});
