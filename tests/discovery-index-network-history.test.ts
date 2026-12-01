import assert from 'node:assert/strict';
import test from 'node:test';

import { NETWORK_HISTORY } from '@gyblos/discovery-index/constants';
import { rollupNetworkHours } from '@gyblos/discovery-index/network-history';
import type { DiscoveryStorage } from '@gyblos/discovery-index/storage';
import { createD1Storage } from '@gyblos/discovery-index/storage-d1';
import { UPTIME } from '@gyblos/discovery-index/uptime';
import { scheduledNetwork } from '@gyblos/discovery-index/worker';

import { createSqliteD1 } from './support/d1-sqlite';
import {
  eachStorage,
  expectError,
  indexNode,
  T0,
} from './support/discovery-index-fixture';

const { slotMs, hourMs, dayMs } = UPTIME;
const TODAY = (Math.floor(T0 / dayMs) + 100) * dayMs;
const NOW = TODAY + 6 * hourMs + 1000;
const nodeA = 'a'.repeat(64);
const hourNumber = (at: number) => Math.floor(at / hourMs);
const TODAY_WINDOW = `/v1/network/history?start=${TODAY}&end=${TODAY + 7 * hourMs}`;

async function rollAll(storage: DiscoveryStorage, now: number) {
  for (let run = await rollupNetworkHours(storage, now); run;)
    run = await rollupNetworkHours(storage, now);
}

eachStorage(
  'an hour is rolled up only one slot after the run that vouches for its last slot',
  async ({ storage }) => {
    const last = hourNumber(TODAY) - 1;
    await rollAll(storage, TODAY + 2 * slotMs);
    const hours = async () =>
      (await storage.networkHours(last - 1, last + 1)).map((row) => row.hour);
    assert.deepEqual(await hours(), [last - 1]);
    await rollAll(storage, TODAY + 3 * slotMs);
    assert.deepEqual(await hours(), [last - 1, last]);
  },
);

eachStorage(
  'only accepted presences count; a catalog alone does not',
  async ({ call, clock, publish }) => {
    clock.now = NOW;
    const seller = indexNode();
    const catalog = seller.catalog(1, { issuedAt: clock.now });
    assert.equal((await publish(catalog)).status, 201);
    const empty = await (await call(TODAY_WINDOW)).json();
    assert.equal(empty.history.at(-1).nodeSlots, 0);
    const presence = await seller.presence(2, catalog, {
      issuedAt: clock.now,
    });
    assert.equal((await publish(presence)).status, 201);
    const seen = await (await call(TODAY_WINDOW)).json();
    assert.equal(seen.history.length, 1);
    assert.equal(seen.history.at(-1).nodeSlots, 1);
    assert.equal(seen.history.at(-1).peak, 1);
  },
);

eachStorage(
  'a request without a window is rejected',
  async ({ call, clock }) => {
    clock.now = NOW;
    for (const query of [
      '',
      '?days=7',
      '?days=30',
      '?days=90',
      '?days=8',
      '?days=07',
      '?days=',
      '?days=7&days=7',
      '?days=7&node=x',
      '?other=1',
    ])
      await expectError(
        await call(`/v1/network/history${query}`),
        400,
        'INVALID_QUERY',
      );
  },
);

eachStorage(
  'heartbeat rows are pruned with uptime retention',
  async ({ storage }) => {
    const old = NOW - (UPTIME.retentionDays + 2) * dayMs;
    await storage.markAlive(old);
    await storage.markAlive(NOW);
    await storage.pruneUptime(NOW);
    const hour = Math.floor(NOW / hourMs);
    assert.deepEqual(
      (await storage.aliveSlots(0, hour + 1)).map((alive) => alive.hour),
      [hour - 1, hour],
    );
  },
);

void test('the scheduled run marks two slots, rolls up hours and logs one code per failure', async (context) => {
  const database = await createSqliteD1();
  if (!database) return context.skip('node:sqlite unavailable');
  const storage = createD1Storage(database);
  const at = TODAY + 2 * hourMs;
  await scheduledNetwork({ DISCOVERY_DB: database }, at);
  const hour = Math.floor(at / hourMs);
  assert.deepEqual(await storage.aliveSlots(0, hour + 1), [
    { hour: hour - 1, slots: 1 << 11 },
    { hour, slots: 1 },
  ]);
  assert.equal(
    (await storage.networkHours(0, hour)).length,
    NETWORK_HISTORY.rollupHoursPerRun,
  );
  await scheduledNetwork({}, at);
  const warn = context.mock.method(console, 'warn', () => undefined);
  database.raw.exec('DROP TABLE discovery_index_heartbeat');
  await scheduledNetwork({ DISCOVERY_DB: database }, at);
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments),
    [['DISCOVERY_HEARTBEAT_FAILED'], ['DISCOVERY_NETWORK_ROLLUP_FAILED']],
  );
});

void test('uptime pruning still runs when the heartbeat table is missing', async (context) => {
  const database = await createSqliteD1();
  if (!database) return context.skip('node:sqlite unavailable');
  const storage = createD1Storage(database);
  await storage.markSeen(nodeA, NOW - (UPTIME.retentionDays + 2) * dayMs, 100);
  database.raw.exec('DROP TABLE discovery_index_heartbeat');
  await assert.rejects(storage.pruneUptime(NOW));
  assert.deepEqual(await storage.seen(nodeA, 0), []);
});

void test('each slot count has its own column name, as D1 keys rows by name', async (context) => {
  const database = await createSqliteD1();
  if (!database) return context.skip('node:sqlite unavailable');
  const queries: string[] = [];
  const storage = createD1Storage({
    prepare: (sql) => (queries.push(sql), database.prepare(sql)),
    batch: (statements) => database.batch(statements),
  });
  await storage.onlineSlots(0, 1);
  const query = queries.find((sql) => sql.includes('group by'));
  assert.deepEqual(
    [...(query ?? '').matchAll(/as "(slot\d+)"/g)].map((match) => match[1]),
    Array.from({ length: UPTIME.slotsPerHour }, (_, bit) => `slot${bit}`),
  );
});
