import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CHANNEL_PROGRAM,
  DEVNET,
  DEVNET_GYBLOS_TREASURY,
  DEVNET_USDC,
} from '@gyblos/config/network';
import { runAggregation } from '@gyblos/metrics-collector/aggregate';
import { base58Encode } from '@gyblos/metrics-collector/chain/base58';
import { runChainIndex } from '@gyblos/metrics-collector/chain/indexer';
import type { ChainStats } from '@gyblos/metrics-collector/stats-chain';
import type { ChainTxPage } from '@gyblos/metrics-collector/stats-chain-txs';

import { DEVNET_CHAIN } from './support/metrics-collector';
import { endpoints, fakeChainRpc } from './support/metrics-collector-chain';
import {
  channel,
  delta,
  instruction,
  lifecycle,
  OTHER_MINT,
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

const SELLER_OWNER = base58Encode(new Uint8Array(32).fill(7));
const FEE_PAYER = 'FeePayer11111111111111111111111111111111111';

function seeded() {
  const database = createCollectorD1();
  channel(database, 'G', { payee: FEE_PAYER, mint: DEVNET_USDC });
  database.raw
    .prepare(
      'UPDATE collector_chain_channels SET recipients_json = ? WHERE channel = ?',
    )
    .run(
      JSON.stringify([
        { owner: SELLER_OWNER, bps: 9600 },
        { owner: DEVNET_GYBLOS_TREASURY, bps: 400 },
      ]),
      'G',
    );
  channel(database, 'N', { payee: FEE_PAYER, mint: DEVNET_USDC, gyblos: 0 });
  channel(database, 'L', { payee: FEE_PAYER, mint: OTHER_MINT });
  const at = Date.UTC(2026, 10, 10);
  const add = (
    label: string,
    slot: number,
    rows: [string, string, { amount?: string; cumulative?: string }?][],
  ) => {
    tx(database, sig(label), at + slot * 1000, 1, { slot });
    rows.forEach(([kind, address, amounts], index) =>
      instruction(database, sig(label), index, kind, address, amounts ?? {}),
    );
  };
  add('A', 100, [['open', 'G', { amount: '1000' }]]);
  add('B', 110, [['top_up', 'G', { amount: '500' }]]);
  add('C', 120, [['settle', 'G', { cumulative: '300' }]]);
  add('D', 130, [['settle', 'G', { cumulative: '200' }]]);
  add('E', 140, [
    ['settle_and_seal', 'G', { cumulative: '2000' }],
    ['distribute', 'G'],
  ]);
  delta(database, sig('E'), 'G', '-1500');
  delta(database, sig('E'), SELLER_OWNER, '1440');
  database.raw
    .prepare(
      'UPDATE collector_chain_instructions SET recipients_json = recipients_json_of_channel.r FROM (SELECT recipients_json AS r FROM collector_chain_channels WHERE channel = ?) AS recipients_json_of_channel WHERE signature = ? AND instruction_index = 1',
    )
    .run('G', sig('E'));
  add('N1', 145, [['open', 'N', { amount: '999' }]]);
  add('L1', 146, [['open', 'L', { amount: '77' }]]);
  add('Fa', 150, [['reclaim', 'G']]);
  add('Fb', 150, [['request_close', 'G']]);
  return database;
}

const EXPECTED = [
  ['Fb', 0, 'request_close', 'G', null],
  ['Fa', 0, 'reclaim', 'G', null],
  ['L1', 0, 'open', 'L', null],
  ['E', 1, 'distribute', 'G', '1440'],
  ['E', 0, 'settle_and_seal', 'G', '1200'],
  ['D', 0, 'settle', 'G', '0'],
  ['C', 0, 'settle', 'G', '300'],
  ['B', 0, 'top_up', 'G', '500'],
  ['A', 0, 'open', 'G', '1000'],
] as const;
const expected = (rows: readonly (typeof EXPECTED)[number][]) =>
  rows.map(([label, index, kind, address, amount]) => [
    sig(label),
    index,
    kind,
    address,
    amount,
  ]);

void test('GET /v1/stats/chain/txs lists Gyblos channel instructions newest first with their amounts', async () => {
  const { app } = collector(seeded());
  const { status, cache, body } = await get(app);
  assert.equal(status, 200);
  assert.equal(cache, 'public, max-age=300');
  assert.deepEqual(
    [body.network, body.programId, body.mint, body.treasury, body.next],
    [DEVNET, CHANNEL_PROGRAM, DEVNET_USDC, DEVNET_GYBLOS_TREASURY, null],
  );
  assert.deepEqual(summary(body.transactions), expected(EXPECTED));
  const open = body.transactions.at(-1)!;
  assert.deepEqual(open, {
    signature: sig('A'),
    instructionIndex: 0,
    slot: 100,
    blockTime: Date.UTC(2026, 10, 10) + 100_000,
    kind: 'open',
    channel: 'G',
    payee: FEE_PAYER,
    recipients: [SELLER_OWNER, DEVNET_GYBLOS_TREASURY],
    amountAtomic: '1000',
    split: null,
    batched: false,
  });
  assert.deepEqual(body.transactions[2]!.recipients, []);
  assert.ok(body.transactions.every((row) => row.channel !== 'N'));
});

void test('pages follow the (slot, signature, instruction) cursor without gaps or repeats', async () => {
  const { app } = collector(seeded());
  const seen: ChainTxPage['transactions'] = [];
  const cursors: (string | null)[] = [];
  let query = '?limit=4';
  for (;;) {
    const { status, body } = await get(app, query);
    assert.equal(status, 200);
    assert.ok(body.transactions.length <= 4);
    seen.push(...body.transactions);
    cursors.push(body.next);
    if (!body.next) break;
    query = `?before=${body.next}&limit=4`;
  }
  assert.deepEqual(summary(seen), expected(EXPECTED));
  assert.deepEqual(cursors, [`140-${sig('E')}-1`, `110-${sig('B')}-0`, null]);
  const exact = await get(app, '?limit=9');
  assert.equal(exact.body.next, null);
  const thirds = await get(app, `?before=130-${sig('D')}-0&limit=3`);
  assert.deepEqual(
    summary(thirds.body.transactions),
    expected(EXPECTED.slice(6)),
  );
  assert.equal(thirds.body.next, null);
});

void test('numbered operation pages report a scoped count and fall back to page one outside history', async () => {
  const { app } = collector(seeded());
  const all = await get(app, '?limit=4&page=2');
  assert.equal(all.status, 200);
  assert.equal(all.body.total, 9);
  assert.equal(all.body.page, 2);
  assert.deepEqual(
    summary(all.body.transactions),
    expected(EXPECTED.slice(4, 8)),
  );
  assert.equal(all.body.next, `110-${sig('B')}-0`);
  const scope = `?limit=4&recipient=${SELLER_OWNER}`;
  const filtered = await get(app, `${scope}&page=2`);
  assert.equal(filtered.body.total, 8);
  assert.deepEqual(
    summary(filtered.body.transactions),
    expected(EXPECTED.slice(5)),
  );
  assert.equal(filtered.body.next, null);
  const outside = await get(app, `${scope}&page=3`);
  const first = await get(app, `${scope}&page=1`);
  assert.equal(first.body.page, 1);
  assert.deepEqual(outside.body, first.body);
  const empty = await get(app, `?recipient=${DEVNET_GYBLOS_TREASURY}&page=2`);
  assert.deepEqual(
    [empty.body.total, empty.body.page, empty.body.transactions],
    [0, 1, []],
  );
  const cursor = await get(app, '?limit=4');
  assert.equal(Object.hasOwn(cursor.body, 'total'), false);
  assert.equal(Object.hasOwn(cursor.body, 'page'), false);
});

void test('the default page is 25 rows and a page holds at most 50', async () => {
  const database = createCollectorD1();
  channel(database, 'G', { mint: DEVNET_USDC });
  for (let slot = 1; slot <= 60; slot += 1) {
    tx(database, sig(`S${slot}`), slot * 1000, 1, { slot });
    instruction(database, sig(`S${slot}`), 0, 'top_up', 'G', { amount: '1' });
  }
  const { app } = collector(database);
  const first = await get(app);
  assert.equal(first.body.transactions.length, 25);
  assert.equal(first.body.transactions[0]!.slot, 60);
  assert.equal(first.body.next, `36-${sig('S36')}-0`);
  const most = await get(app, '?limit=50');
  assert.equal(most.body.transactions.length, 50);
  assert.equal(most.body.next, `11-${sig('S11')}-0`);
});

void test('a malformed, unknown or repeated query parameter answers 400 INVALID_QUERY uncached', async () => {
  const { app } = collector(seeded());
  for (const query of [
    '?page=0',
    '?page=01',
    '?page=1000000',
    '?page=2&limit=4',
    `?before=130-${sig('D')}-0&page=2`,
    '?limit=0',
    '?limit=51',
    '?limit=01',
    '?limit=abc',
    '?limit=',
    '?limit=1&limit=2',
    '?before=nope',
    `?before=1-${sig('A')}`,
    `?before=1-${sig('A')}-x`,
    `?before=1-${sig('A')}-1000`,
    `?before=1234567890123456-${sig('A')}-0`,
    `?before=1-${'0'.repeat(87)}-0`,
    `?before=1-${sig('A')}-0&before=1-${sig('A')}-0`,
    '?from=2026-11-01',
    `?before=0100-${sig('A')}-0`,
    `?before=100-${sig('A')}-00`,
    `?before=100-${sig('A')}-01`,
    `?limit=4&before=100-${sig('A')}-0`,
    '?=ignored',
    `?before=100-${sig('A')}-0&=x`,
    '?limit=25',
  ]) {
    const { status, cache, body } = await get(app, query);
    assert.equal(status, 400, query);
    assert.equal(cache, 'no-store', query);
    assert.deepEqual(body, { error: 'INVALID_QUERY' }, query);
  }
});

void test('the route only reads, spends the read budget, and fails closed without a reader', async () => {
  const database = seeded();
  const { app, read, ip } = collector(database);
  database.log.length = 0;
  assert.equal((await get(app, `?before=150-${sig('Fa')}-0`)).status, 200);
  assert.ok(database.log.length > 0);
  for (const entry of database.log) {
    assert.match(
      entry.sql.trimStart(),
      /^with "page" as \(select [\s\S]*\) select [\s\S]* from "page" /i,
    );
    assert.doesNotMatch(
      entry.sql,
      /\b(insert|update|delete|replace|upsert|create|drop|alter)\b/i,
    );
  }
  assert.equal(database.log.length, 1);
  assert.equal(database.log[0]!.sql.match(/\blimit\b/gi)?.length, 1);
  const statement = database.log[0]!.sql.toLowerCase();
  assert.ok(statement.search(/\blimit\b/) < statement.indexOf('from "page"'));
  assert.equal(read.keys.length, 1);
  assert.equal(ip.keys.length, 0);
  const limited = collector(database, { read: false });
  assert.equal((await get(limited.app)).status, 429);
  const missing = collector(database, { withReader: false });
  const answer = await get(missing.app);
  assert.deepEqual(
    [answer.status, answer.body],
    [503, { error: 'COLLECTOR_UNAVAILABLE' }],
  );
});

void test('the real devnet lifecycle lists its instructions with the amounts the chain stats sum', async () => {
  const database = createCollectorD1();
  await runChainIndex(
    database,
    endpoints(fakeChainRpc(lifecycle(DEVNET_USDC)).rpc),
    1000,
    DEVNET_CHAIN,
  );
  await runAggregation(database, 2000, DEVNET_CHAIN);
  const { app } = collector(database);
  const { body } = await get(app);
  assert.deepEqual(
    body.transactions.map((row) => row.kind),
    ['reclaim', 'distribute', 'settle_and_seal', 'open'],
  );
  const stats = (await (
    await app.request(`${ORIGIN}/v1/stats/chain?from=2026-11-01&to=2026-11-20`)
  ).json()) as ChainStats;
  const usdc = stats.days.flatMap((day) =>
    day.gyblosClaimed ? [day.gyblosClaimed.usdc] : [],
  );
  const sum = (values: (string | null | undefined)[]) =>
    values.reduce((total, value) => total + BigInt(value ?? 0), 0n);
  const amountOf = (kind: string) =>
    body.transactions.find((row) => row.kind === kind)!.amountAtomic;
  assert.equal(
    BigInt(amountOf('open')!),
    sum(usdc.map((day) => day.depositedAtomic)),
  );
  assert.equal(
    BigInt(amountOf('settle_and_seal')!),
    sum(usdc.map((day) => day.settledAtomic)),
  );
  assert.equal(
    BigInt(amountOf('distribute')!),
    sum(usdc.map((day) => day.paidOutAtomic)),
  );
});

void test('a cursor of slot or index 0 is canonical and accepted', async () => {
  const { app } = collector(seeded());
  for (const query of [
    `?before=0-${sig('A')}-0`,
    `?before=100-${sig('A')}-0&limit=4`,
  ])
    assert.equal((await get(app, query)).status, 200, query);
});

void test('settles in one slot count in the order of the daily aggregate', async () => {
  const database = createCollectorD1();
  channel(database, 'G', { mint: DEVNET_USDC });
  const at = Date.UTC(2026, 10, 10);
  tx(database, sig('Open'), at, 1, { slot: 10 });
  instruction(database, sig('Open'), 0, 'open', 'G', { amount: '1000' });
  tx(database, sig('Sa'), at + 1000, 1, { slot: 20 });
  instruction(database, sig('Sa'), 0, 'settle', 'G', { cumulative: '800' });
  tx(database, sig('Sb'), at + 1000, 1, { slot: 20 });
  instruction(database, sig('Sb'), 0, 'settle', 'G', { cumulative: '500' });
  await runAggregation(database, at + 10 * 86_400_000, DEVNET_CHAIN);
  const { app } = collector(database);
  const { body } = await get(app);
  assert.deepEqual(summary(body.transactions), [
    [sig('Sb'), 0, 'settle', 'G', '500'],
    [sig('Sa'), 0, 'settle', 'G', '300'],
    [sig('Open'), 0, 'open', 'G', '1000'],
  ]);
  const stats = (await (
    await app.request(`${ORIGIN}/v1/stats/chain?from=2026-11-10&to=2026-11-10`)
  ).json()) as ChainStats;
  assert.equal(stats.days[0]!.gyblosClaimed!.usdc.settledAtomic, '800');
});
