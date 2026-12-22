import assert from 'node:assert/strict';
import test from 'node:test';

import { DEVNET_USDC } from '@gyblos/config/network';
import { runChainIndex } from '@gyblos/metrics-collector/chain/indexer';
import { CHAIN_INDEX } from '@gyblos/metrics-collector/constants';
import type {
  ChainStats,
  ChainWindowStats,
} from '@gyblos/metrics-collector/stats-chain';

import { DEVNET_CHAIN } from './support/metrics-collector';
import { endpoints, fakeChainRpc } from './support/metrics-collector-chain';
import { CHANNEL, openAccount } from './support/metrics-collector-chain-index';
import {
  channel,
  instruction,
  lifecycle,
  OTHER_MINT,
  tx,
} from './support/metrics-collector-chain-rows';
import { collector, ORIGIN, sig } from './support/metrics-collector-chain-txs';
import {
  createCollectorD1,
  type SqliteD1,
} from './support/metrics-collector-d1';

const HOUR = 3_600_000;
const START = Date.UTC(2026, 10, 19);
const OPENED = START + HOUR;
const EARLY = START + 2 * HOUR;
const LATE = START + 3 * HOUR;

interface Follow {
  followedAt?: number | null;
  status?: string | null;
  following?: number;
  gyblos?: number;
  mint?: string;
}

function followed(database: SqliteD1, address: string, follow: Follow = {}) {
  channel(database, address, {
    mint: follow.mint ?? DEVNET_USDC,
    gyblos: follow.gyblos ?? 1,
  });
  database.raw
    .prepare(
      'UPDATE collector_chain_channels SET following = ?, followed_at = ?, status = ?, opened_at = ? WHERE channel = ?',
    )
    .run(
      follow.following ?? 1,
      follow.followedAt === undefined ? EARLY : follow.followedAt,
      follow.status === undefined ? 'open' : follow.status,
      OPENED,
      address,
    );
}

function paidOut(database: SqliteD1, address: string) {
  const signature = sig(address);
  tx(database, signature, EARLY, 1);
  instruction(database, signature, 0, 'distribute', address);
}

async function readTo(database: SqliteD1) {
  const { app } = collector(database);
  const read = async <T extends ChainStats | ChainWindowStats>(
    query: string,
  ) => {
    const response = await app.request(`${ORIGIN}/v1/stats/chain?${query}`);
    assert.equal(response.status, 200, query);
    return ((await response.json()) as T).index;
  };
  const days = await read<ChainStats>('from=2026-11-19&to=2026-11-19');
  const window = await read<ChainWindowStats>(
    `start=${START}&end=${START + 24 * HOUR}`,
  );
  assert.deepEqual(days, window);
  assert.ok(days);
  return days.payoutsReadTo;
}

function indexed() {
  const database = createCollectorD1();
  database.raw
    .prepare(
      'INSERT INTO collector_chain_cursor (id, gap_full, backfill_full, backfill_done, updated_at) VALUES (1, 0, 0, 1, ?)',
    )
    .run(LATE);
  return database;
}

void test('payouts are read up to the oldest poll of a channel that can still pay', async () => {
  const database = indexed();
  assert.equal(await readTo(database), null);
  followed(database, 'late', { followedAt: LATE });
  assert.equal(await readTo(database), LATE);
  followed(database, 'early', { status: 'closing' });
  assert.equal(await readTo(database), EARLY);
  followed(database, 'new', { followedAt: null, status: null });
  assert.equal(await readTo(database), OPENED);
});

void test('a channel whose last payout is read no longer holds the time back', async () => {
  for (const status of ['distributed', 'closed']) {
    const database = indexed();
    followed(database, 'done', { status });
    assert.equal(await readTo(database), EARLY, `${status}, payout unread`);
    paidOut(database, 'done');
    assert.equal(await readTo(database), null, `${status}, payout read`);
  }
  const database = indexed();
  followed(database, 'partial', { status: 'open' });
  paidOut(database, 'partial');
  assert.equal(await readTo(database), EARLY);
});

void test('only followed Gyblos channels in USDC hold the time back', async () => {
  const database = indexed();
  followed(database, 'left', { following: 0 });
  followed(database, 'foreign', { gyblos: 0 });
  followed(database, 'token', { mint: OTHER_MINT });
  assert.equal(await readTo(database), null);
});

void test('each chain run moves the time, and the run that reads the payout clears it', async () => {
  const database = createCollectorD1();
  const [, payout, open] = lifecycle(DEVNET_USDC);
  assert.ok(payout && open);
  const history = [open];
  const { rpc } = fakeChainRpc(history, { [CHANNEL]: openAccount });
  const run = (now: number) =>
    runChainIndex(database, endpoints(rpc), now, DEVNET_CHAIN);
  await run(EARLY);
  assert.equal(await readTo(database), EARLY);
  history.unshift(payout);
  const soon = EARLY + CHAIN_INDEX.followIntervalMs / 2;
  await run(soon);
  assert.equal(await readTo(database), EARLY);
  const later = EARLY + CHAIN_INDEX.followIntervalMs;
  const gone = fakeChainRpc(history, { [CHANNEL]: null });
  await runChainIndex(database, endpoints(gone.rpc), later, DEVNET_CHAIN);
  assert.equal(await readTo(database), null);
});
