import assert from 'node:assert/strict';
import test from 'node:test';

import { DEVNET_GYBLOS_TREASURY, DEVNET_USDC } from '@gyblos/config/network';
import { createMetricsCollector } from '@gyblos/metrics-collector/app';
import { base58Encode } from '@gyblos/metrics-collector/chain/base58';
import { COLLECTOR_LIMITERS } from '@gyblos/metrics-collector/constants';
import type { ChainChannelPage } from '@gyblos/metrics-collector/stats-chain-channels';
import { CHAIN_CHANNEL_LIST } from '@gyblos/metrics-collector/stats-chain-channels-constants';
import { chainChannelReader } from '@gyblos/metrics-collector/stats-chain-channels-read';
import { statsReader } from '@gyblos/metrics-collector/stats-reader';
import { createD1Storage } from '@gyblos/metrics-collector/storage-d1';

import { DEVNET_CHAIN, fakeLimiter } from './support/metrics-collector';
import {
  channel,
  instruction,
  tx,
} from './support/metrics-collector-chain-rows';
import { sig } from './support/metrics-collector-chain-txs';
import {
  createCollectorD1,
  type SqliteD1,
} from './support/metrics-collector-d1';

const ORIGIN = 'https://collector.test';
const owner = (fill: number) => base58Encode(new Uint8Array(32).fill(fill));
const PAYER = owner(3);
const OTHER_PAYER = owner(4);
const SELLER = owner(7);
const AT = Date.UTC(2026, 10, 10);
const time = (slot: number) => AT + slot * 1000;

function opened(
  database: SqliteD1,
  address: string,
  slot: number,
  terms: { payer?: string; gyblos?: number; mint?: string } = {},
) {
  channel(database, address, {
    payer: terms.payer ?? PAYER,
    payee: SELLER,
    mint: terms.mint ?? DEVNET_USDC,
    gyblos: terms.gyblos ?? 1,
  });
  database.raw
    .prepare(
      'UPDATE collector_chain_channels SET opened_at = ?, recipients_json = ? WHERE channel = ?',
    )
    .run(
      time(slot),
      JSON.stringify([
        { owner: SELLER, bps: 9500 },
        { owner: DEVNET_GYBLOS_TREASURY, bps: 500 },
      ]),
      address,
    );
}

function step(
  database: SqliteD1,
  label: string,
  slot: number,
  steps: [kind: string, channel: string, amounts?: Record<string, string>][],
) {
  tx(database, sig(label), time(slot), 1, { slot });
  steps.forEach(([kind, address, amounts], index) =>
    instruction(database, sig(label), index, kind, address, amounts),
  );
}

function seeded() {
  const database = createCollectorD1();
  opened(database, 'A', 10);
  step(database, 'A1', 10, [['open', 'A', { amount: '1000' }]]);
  step(database, 'A2', 20, [['settle', 'A', { cumulative: '300' }]]);
  step(database, 'A3', 30, [
    ['settle_and_seal', 'A', { cumulative: '400' }],
    ['distribute', 'A'],
  ]);
  opened(database, 'B', 40);
  step(database, 'B1', 40, [['open', 'B', { amount: '500' }]]);
  step(database, 'B2', 50, [['top_up', 'B', { amount: '250' }]]);
  step(database, 'B3', 60, [['settle', 'B', { cumulative: '900' }]]);
  opened(database, 'C', 70);
  step(database, 'C1', 70, [['open', 'C', { amount: '200' }]]);
  step(database, 'C2', 80, [['request_close', 'C']]);
  opened(database, 'D', 90);
  step(database, 'D1', 90, [['open', 'D', { amount: '300' }]]);
  step(database, 'D2', 100, [['request_close', 'D']]);
  step(database, 'D3', 110, [
    ['seal', 'D'],
    ['distribute', 'D'],
  ]);
  opened(database, 'E', 120, { gyblos: 0 });
  step(database, 'E1', 120, [['open', 'E', { amount: '5' }]]);
  opened(database, 'F', 130, { payer: OTHER_PAYER });
  step(database, 'F1', 130, [['open', 'F', { amount: '5' }]]);
  opened(database, 'G', 140, {
    mint: 'So11111111111111111111111111111111111111112',
  });
  step(database, 'G1', 140, [['open', 'G', { amount: '5' }]]);
  return database;
}

function collector(database: SqliteD1, withReader = true, read = true) {
  return createMetricsCollector({
    chain: DEVNET_CHAIN,
    storage: createD1Storage(database),
    stats: statsReader(database, DEVNET_CHAIN),
    ...(withReader
      ? { chainChannels: chainChannelReader(database, DEVNET_CHAIN) }
      : {}),
    limiters: {
      [COLLECTOR_LIMITERS.IP]: fakeLimiter(),
      [COLLECTOR_LIMITERS.NODE]: fakeLimiter(),
      [COLLECTOR_LIMITERS.GLOBAL]: fakeLimiter(),
      [COLLECTOR_LIMITERS.READ]: fakeLimiter(read),
    },
    now: () => Date.UTC(2026, 10, 20),
  });
}

async function get(app: ReturnType<typeof collector>, query: string) {
  const response = await app.request(
    `${ORIGIN}${CHAIN_CHANNEL_LIST.route}${query}`,
  );
  return {
    status: response.status,
    cache: response.headers.get('Cache-Control'),
    body: (await response.json()) as ChainChannelPage & { error?: string },
  };
}

void test('a payer lists its Gyblos USDC channels newest first, with deposit, spent, refund and how each closed', async () => {
  assert.equal(CHAIN_CHANNEL_LIST.route, '/v1/stats/chain/channels');
  const app = collector(seeded());
  const { status, cache, body } = await get(app, `?payer=${PAYER}`);
  assert.equal(status, 200);
  assert.equal(cache, 'public, max-age=300');
  assert.deepEqual(
    {
      network: body.network,
      programId: body.programId,
      mint: body.mint,
      payer: body.payer,
      total: body.total,
      page: body.page,
    },
    {
      network: DEVNET_CHAIN.caip2,
      programId: DEVNET_CHAIN.channelProgram,
      mint: DEVNET_USDC,
      payer: PAYER,
      total: 4,
      page: 1,
    },
  );
  assert.deepEqual(body.channels, [
    {
      channel: 'D',
      payee: SELLER,
      recipients: [SELLER, DEVNET_GYBLOS_TREASURY],
      openedAt: time(90),
      state: 'closed',
      depositAtomic: '300',
      spentAtomic: '0',
      refundAtomic: '300',
      closedAt: time(110),
      closeKind: 'seal',
      closeSignature: sig('D3'),
    },
    {
      channel: 'C',
      payee: SELLER,
      recipients: [SELLER, DEVNET_GYBLOS_TREASURY],
      openedAt: time(70),
      state: 'closing',
      depositAtomic: '200',
      spentAtomic: '0',
      refundAtomic: null,
      closedAt: null,
      closeKind: null,
      closeSignature: null,
    },
    {
      channel: 'B',
      payee: SELLER,
      recipients: [SELLER, DEVNET_GYBLOS_TREASURY],
      openedAt: time(40),
      state: 'open',
      depositAtomic: '750',
      spentAtomic: '750',
      refundAtomic: null,
      closedAt: null,
      closeKind: null,
      closeSignature: null,
    },
    {
      channel: 'A',
      payee: SELLER,
      recipients: [SELLER, DEVNET_GYBLOS_TREASURY],
      openedAt: time(10),
      state: 'closed',
      depositAtomic: '1000',
      spentAtomic: '400',
      refundAtomic: '600',
      closedAt: time(30),
      closeKind: 'settle_and_seal',
      closeSignature: sig('A3'),
    },
  ]);
  const none = await get(app, `?payer=${owner(11)}`);
  assert.deepEqual([none.body.total, none.body.channels], [0, []]);
});

void test('channels are paged by number with a capped limit, and every read is read-only', async () => {
  const database = seeded();
  const app = collector(database);
  database.log.length = 0;
  const first = await get(app, `?payer=${PAYER}&limit=3`);
  assert.deepEqual(
    [
      first.body.total,
      first.body.page,
      first.body.channels.map((row) => row.channel),
    ],
    [4, 1, ['D', 'C', 'B']],
  );
  const second = await get(app, `?payer=${PAYER}&limit=3&page=2`);
  assert.deepEqual(
    [second.body.page, second.body.channels.map((row) => row.channel)],
    [2, ['A']],
  );
  const beyond = await get(app, `?payer=${PAYER}&page=9`);
  assert.deepEqual([beyond.body.page, beyond.body.channels], [9, []]);
  assert.ok(database.log.length > 0);
  for (const entry of database.log)
    assert.doesNotMatch(
      entry.sql,
      /\b(insert|update|delete|replace|upsert|create|drop|alter)\b/i,
    );
  assert.ok(database.log.every((entry) => !entry.sql.includes(PAYER)));
  assert.equal(CHAIN_CHANNEL_LIST.maxLimit, 50);
});

void test('a missing, malformed, repeated or misplaced parameter answers 400 INVALID_QUERY uncached', async () => {
  const app = collector(seeded());
  for (const query of [
    '',
    '?payer=',
    '?payer=abc',
    `?payer=${PAYER.slice(0, -1)}0`,
    `?payer=1${PAYER}`,
    `?payer=${base58Encode(new Uint8Array(31).fill(3))}`,
    `?payer=${PAYER}&payer=${PAYER}`,
    `?limit=3&payer=${PAYER}`,
    `?payer=${PAYER}&page=2&limit=3`,
    `?payer=${PAYER}&limit=25`,
    `?payer=${PAYER}&limit=51`,
    `?payer=${PAYER}&limit=0`,
    `?payer=${PAYER}&page=0`,
    `?payer=${PAYER}&page=01`,
    `?payer=${PAYER}&page=1000000`,
    `?payer=${PAYER}&recipient=${SELLER}`,
    `?payer=${PAYER}&x`,
    `?payer=%${PAYER.charCodeAt(0).toString(16)}${PAYER.slice(1)}`,
  ]) {
    const { status, cache, body } = await get(app, query);
    assert.equal(status, 400, query);
    assert.equal(cache, 'no-store', query);
    assert.deepEqual(body, { error: 'INVALID_QUERY' }, query);
  }
});

void test('the route spends the public read budget and answers 503 COLLECTOR_UNAVAILABLE without a reader', async () => {
  const limited = await get(
    collector(seeded(), true, false),
    `?payer=${PAYER}`,
  );
  assert.equal(limited.status, 429);
  const answer = await get(collector(seeded(), false), `?payer=${PAYER}`);
  assert.deepEqual(
    [answer.status, answer.body],
    [503, { error: 'COLLECTOR_UNAVAILABLE' }],
  );
});
