import assert from 'node:assert/strict';
import test from 'node:test';

import { DEVNET_USDC } from '@gyblos/config/network';
import { runChainIndex } from '@gyblos/metrics-collector/chain/indexer';
import {
  ChainRpcError,
  type ChainRpc,
} from '@gyblos/metrics-collector/chain/rpc';
import {
  CHAIN_CHANNEL_CLOSED,
  CHAIN_CHANNEL_DISTRIBUTED,
  CHAIN_INDEX,
} from '@gyblos/metrics-collector/constants';
import type {
  ChainStats,
  ChainWindowStats,
} from '@gyblos/metrics-collector/stats-chain';

import { DEVNET_CHAIN } from './support/metrics-collector';
import {
  endpoints,
  fakeChainRpc,
  PROGRAM,
  withSignature,
  type ChainEntry,
} from './support/metrics-collector-chain';
import {
  CHANNEL,
  gyblosOpens,
  openAccount,
} from './support/metrics-collector-chain-index';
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
  readTo?: number | null;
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
      'UPDATE collector_chain_channels SET following = ?, read_to = ?, status = ?, opened_at = ? WHERE channel = ?',
    )
    .run(
      follow.following ?? 1,
      follow.readTo === undefined ? EARLY : follow.readTo,
      follow.status === undefined ? 'open' : follow.status,
      OPENED,
      address,
    );
}

function onChain(
  database: SqliteD1,
  address: string,
  slot: number,
  ...kinds: string[]
) {
  const signature = sig(`${address}${slot}`);
  tx(database, signature, EARLY, 1, { slot });
  for (const [index, kind] of kinds.entries())
    instruction(database, signature, index, kind, address);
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
      'INSERT INTO collector_chain_cursor (id, gap_full, backfill_full, backfill_done, updated_at, read_to) VALUES (1, 0, 0, 1, ?, ?)',
    )
    .run(LATE, LATE);
  return database;
}

void test('payouts are read up to the oldest poll of a channel that can still pay', async () => {
  const database = indexed();
  assert.equal(await readTo(database), null);
  followed(database, 'late', { readTo: LATE });
  assert.equal(await readTo(database), LATE);
  followed(database, 'early', { status: 'closing' });
  assert.equal(await readTo(database), EARLY);
  followed(database, 'new', { readTo: null, status: null });
  assert.equal(await readTo(database), OPENED);
});

void test('no time is given while part of the history is not read yet', async () => {
  const database = indexed();
  followed(database, 'late', { readTo: LATE });
  database.raw.exec('UPDATE collector_chain_cursor SET backfill_done = 0');
  assert.equal(await readTo(database), null);
  database.raw.exec('UPDATE collector_chain_cursor SET backfill_done = 1');
  assert.equal(await readTo(database), LATE);
});

void test('a channel whose last payout is read no longer holds the time back', async () => {
  for (const status of [CHAIN_CHANNEL_DISTRIBUTED, CHAIN_CHANNEL_CLOSED]) {
    const database = indexed();
    followed(database, 'done', { status });
    assert.equal(await readTo(database), EARLY, `${status}, nothing read`);
    onChain(database, 'done', 1, 'distribute');
    onChain(database, 'done', 2, 'seal');
    assert.equal(await readTo(database), EARLY, `${status}, early payout read`);
    onChain(database, 'done', 3, 'distribute');
    assert.equal(await readTo(database), null, `${status}, last payout read`);
  }
  const database = indexed();
  followed(database, 'open');
  onChain(database, 'open', 1, 'distribute');
  assert.equal(await readTo(database), EARLY);
});

void test('only followed Gyblos channels in USDC hold the time back', async () => {
  const database = indexed();
  followed(database, 'left', { following: 0 });
  followed(database, 'foreign', { gyblos: 0 });
  followed(database, 'token', { mint: OTHER_MINT });
  assert.equal(await readTo(database), null);
});

const LATER = EARLY + CHAIN_INDEX.followIntervalMs;
const AT_LAST = LATER + CHAIN_INDEX.followIntervalMs;

function story() {
  const database = createCollectorD1();
  const [, payout, open] = lifecycle(DEVNET_USDC);
  assert.ok(payout && open);
  const history = [open];
  const run = (
    now: number,
    {
      live = true,
      budget,
      rpc = (chain: ChainRpc) => chain,
    }: {
      live?: boolean;
      budget?: number;
      rpc?: (chain: ChainRpc) => ChainRpc;
    } = {},
  ) => {
    const chain = fakeChainRpc(history, {
      [CHANNEL]: live ? openAccount : null,
    });
    return runChainIndex(
      database,
      endpoints(rpc(chain.rpc), budget),
      now,
      DEVNET_CHAIN,
    );
  };
  const filler = (count: number, address: string, slot: number) =>
    Array.from({ length: count }, (_, index) =>
      withSignature(`filler${index}`, undefined, {
        slot,
        addresses: [address],
      }),
    );
  return { database, history, payout, open, run, filler };
}

void test('each chain run moves the time, and the run that reads the payout clears it', async () => {
  const { database, history, payout, run } = story();
  await run(EARLY);
  assert.equal(await readTo(database), EARLY);
  history.unshift(payout);
  await run(EARLY + CHAIN_INDEX.followIntervalMs / 2);
  assert.equal(await readTo(database), EARLY);
  await run(LATER, { live: false });
  assert.equal(await readTo(database), null);
});

void test('a poll that did not read everything leaves the time where it was', async () => {
  const unread = {
    'too many transactions': async ({
      history,
      payout,
      run,
      filler,
    }: ReturnType<typeof story>) => {
      history.unshift(
        payout,
        ...filler(
          CHAIN_INDEX.maxReadsPerChannelPoll,
          CHANNEL,
          payout.listed.slot,
        ),
      );
      await run(LATER);
    },
    'no calls left': async ({
      history,
      payout,
      run,
    }: ReturnType<typeof story>) => {
      history.unshift(payout);
      await run(LATER, { budget: 2 });
    },
    'a transaction that cannot be read': async ({
      history,
      payout,
      run,
    }: ReturnType<typeof story>) => {
      history.unshift(payout);
      await assert.rejects(
        run(LATER, {
          rpc: (chain) => ({
            ...chain,
            transaction: () =>
              Promise.reject(new ChainRpcError('transaction unavailable')),
          }),
        }),
      );
    },
  };
  for (const [name, poll] of Object.entries(unread)) {
    const chain = story();
    await chain.run(EARLY);
    await poll(chain);
    const [polled] = chain.database.rows(
      'SELECT followed_at FROM collector_chain_channels',
    );
    assert.equal(polled?.followed_at, LATER, name);
    assert.equal(await readTo(chain.database), EARLY, name);
    await chain.run(AT_LAST, { live: false });
    assert.equal(await readTo(chain.database), null, name);
  }
});

void test('channels opened in a part of the list not read yet hold the time back', async () => {
  const failing = story();
  await failing.run(EARLY);
  await assert.rejects(
    failing.run(LATER, {
      rpc: (chain) => ({
        ...chain,
        signatures: (address, range) =>
          address === PROGRAM
            ? Promise.reject(new ChainRpcError('list unavailable'))
            : chain.signatures(address, range),
      }),
    }),
  );
  assert.equal(await readTo(failing.database), EARLY);
  await failing.run(AT_LAST);
  assert.equal(await readTo(failing.database), AT_LAST);

  const gap = story();
  await gap.run(EARLY);
  const [other] = gyblosOpens(1) as [ChainEntry];
  gap.history.unshift(
    ...gap.filler(CHAIN_INDEX.signaturesPerPage, PROGRAM, other.listed.slot),
    other,
  );
  await gap.run(LATER);
  assert.equal(await readTo(gap.database), EARLY);
  await gap.run(AT_LAST);
  assert.equal(await readTo(gap.database), AT_LAST);
});
