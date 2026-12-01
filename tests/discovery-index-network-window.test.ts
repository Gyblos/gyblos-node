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
  T0,
} from './support/discovery-index-fixture';

const { slotMs, hourMs, dayMs } = UPTIME;
const TODAY = (Math.floor(T0 / dayMs) + 100) * dayMs;
const YESTERDAY = TODAY - dayMs;
const DAY0 = TODAY - 2 * dayMs;
const NOW = TODAY + 6 * hourMs + 1000;
const LOCAL = 3 * hourMs;
const nodeA = 'a'.repeat(64);
const nodeB = 'b'.repeat(64);
const nodeC = 'c'.repeat(64);
const hourNumber = (at: number) => Math.floor(at / hourMs);

interface Bucket {
  start: number;
  end: number;
  state: string;
  averageOnline: number | null;
  peak: number | null;
  nodeSlots: number | null;
  coveredSlots: number | null;
  expectedSlots: number;
}

async function rollAll(
  roll: (storage: DiscoveryStorage, now: number) => Promise<number>,
  storage: DiscoveryStorage,
  now: number,
) {
  const runs: number[] = [];
  for (let run = await roll(storage, now); run; run = await roll(storage, now))
    runs.push(run);
  return runs;
}

async function seed(storage: DiscoveryStorage) {
  for (let slot = 0; slot < UPTIME.slotsPerHour; slot++)
    await storage.markSeen(nodeA, YESTERDAY + slot * slotMs + 1, 100);
  await storage.markSeen(nodeB, YESTERDAY + 5 * slotMs + 2, 100);
  await storage.markSeen(nodeB, YESTERDAY + 6 * slotMs + 2, 100);
  await storage.markSeen(nodeC, YESTERDAY + hourMs + 3, 100);
  await storage.markSeen(nodeC, YESTERDAY + 20 * hourMs + 3, 100);
  for (let at = YESTERDAY + slotMs; at < TODAY; at += 2 * slotMs)
    await storage.markAlive(at);
  await storage.markSeen(nodeA, DAY0 + 7 * hourMs, 100);
  await storage.markSeen(nodeA, TODAY + 4 * hourMs + 1, 100);
  await storage.markSeen(nodeB, TODAY + 6 * hourMs + 1, 100);
  await storage.markAlive(NOW);
}

const windowPath = (start: number, cuts: readonly number[], end: number) =>
  `/v1/network/history?start=${start}&end=${end}${
    cuts.length ? `&cuts=${cuts.join(',')}` : ''
  }`;

const LOCAL_DAYS = windowPath(
  DAY0 + LOCAL,
  [YESTERDAY + LOCAL, TODAY + LOCAL],
  TODAY + 7 * hourMs,
);

eachStorage(
  'a window cut at UTC midnights reports whole UTC days',
  async ({ call, clock, storage }) => {
    clock.now = NOW;
    await seed(storage);
    await rollAll(rollupNetworkHours, storage, NOW);
    const body = await (
      await call(windowPath(DAY0, [YESTERDAY, TODAY], TODAY + 7 * hourMs))
    ).json();
    assert.deepEqual(body.history, [
      {
        start: DAY0,
        end: YESTERDAY,
        state: 'final',
        averageOnline: 0.0035,
        peak: 1,
        nodeSlots: 1,
        coveredSlots: 0,
        expectedSlots: 288,
      },
      {
        start: YESTERDAY,
        end: TODAY,
        state: 'final',
        averageOnline: 0.0556,
        peak: 2,
        nodeSlots: 16,
        coveredSlots: 288,
        expectedSlots: 288,
      },
      {
        start: TODAY,
        end: TODAY + 7 * hourMs,
        state: 'partial',
        averageOnline: 0.0274,
        peak: 1,
        nodeSlots: 2,
        coveredSlots: 2,
        expectedSlots: 73,
      },
    ]);
  },
);

eachStorage(
  'settled hours of the longest window are rolled up in bounded runs',
  async ({ storage }) => {
    const runs = await rollAll(rollupNetworkHours, storage, NOW);
    assert.equal(runs[0], NETWORK_HISTORY.rollupHoursPerRun);
    const first = hourNumber(NOW) + 1 - NETWORK_HISTORY.maxWindowDays * 24;
    const settled = hourNumber(NOW - NETWORK_HISTORY.settleSlots * slotMs);
    assert.equal(
      runs.reduce((total, run) => total + run, 0),
      settled - first,
    );
    const hours = await storage.networkHours(0, hourNumber(NOW) + 1);
    assert.equal(hours[0]?.hour, first);
    assert.equal(hours.at(-1)?.hour, settled - 1);
  },
);

eachStorage(
  'a window is cut at the given instants and its last bucket is counted live',
  async ({ call, clock, storage }) => {
    clock.now = NOW;
    await seed(storage);
    const before = await (await call(LOCAL_DAYS)).json();
    assert.deepEqual(
      before.history.map((bucket: Bucket) => [bucket.state, bucket.nodeSlots]),
      [
        ['pending', null],
        ['pending', null],
        ['partial', 2],
      ],
    );
    await rollAll(rollupNetworkHours, storage, NOW);
    clock.now += 60_000;
    const response = await call(LOCAL_DAYS);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    const body = await response.json();
    assert.equal(body.start, DAY0 + LOCAL);
    assert.equal(body.end, TODAY + 7 * hourMs);
    assert.equal(body.slotMs, slotMs);
    assert.deepEqual(body.history, [
      {
        start: DAY0 + LOCAL,
        end: YESTERDAY + LOCAL,
        state: 'final',
        averageOnline: 0.0556,
        peak: 2,
        nodeSlots: 16,
        coveredSlots: 36,
        expectedSlots: 288,
      },
      {
        start: YESTERDAY + LOCAL,
        end: TODAY + LOCAL,
        state: 'final',
        averageOnline: 0.0035,
        peak: 1,
        nodeSlots: 1,
        coveredSlots: 252,
        expectedSlots: 288,
      },
      {
        start: TODAY + LOCAL,
        end: TODAY + 7 * hourMs,
        state: 'partial',
        averageOnline: 0.0541,
        peak: 1,
        nodeSlots: 2,
        coveredSlots: 2,
        expectedSlots: 37,
      },
    ]);
  },
);

eachStorage(
  'an hour that settled before the next rollup is still counted live',
  async ({ call, clock, storage }) => {
    await seed(storage);
    await rollAll(rollupNetworkHours, storage, NOW);
    clock.now = TODAY + 6 * hourMs + 20 * 60_000;
    const lagging = await (
      await call(windowPath(TODAY + LOCAL, [], TODAY + 7 * hourMs))
    ).json();
    assert.deepEqual(
      [lagging.history[0].state, lagging.history[0].nodeSlots],
      ['partial', 2],
    );
  },
);

eachStorage(
  'a bucket that ended before its slots settled is still partial',
  async ({ call, clock, storage }) => {
    clock.now = NOW;
    await seed(storage);
    await rollAll(rollupNetworkHours, storage, NOW);
    const body = await (
      await call(windowPath(TODAY + LOCAL, [], TODAY + 6 * hourMs))
    ).json();
    assert.deepEqual(
      [body.history[0].state, body.history[0].expectedSlots],
      ['partial', 36],
    );
  },
);

eachStorage(
  'after a stalled rollup the hours since the last summary are counted live',
  async ({ call, clock, storage }) => {
    await seed(storage);
    await rollAll(rollupNetworkHours, storage, NOW);
    clock.now = NOW + 3 * hourMs;
    const body = await (
      await call(windowPath(TODAY + LOCAL, [], TODAY + 10 * hourMs))
    ).json();
    assert.deepEqual(
      [body.history[0].state, body.history[0].nodeSlots],
      ['partial', 2],
    );
  },
);

eachStorage(
  'at most the last 24 unsummarized hours are counted live',
  async ({ call, clock, storage }) => {
    await seed(storage);
    await rollAll(rollupNetworkHours, storage, NOW);
    clock.now = NOW + 26 * hourMs;
    const end = TODAY + 33 * hourMs;
    const body = await (
      await call(windowPath(TODAY + LOCAL, [end - 24 * hourMs], end))
    ).json();
    assert.deepEqual(
      body.history.map((bucket: Bucket) => [bucket.state, bucket.nodeSlots]),
      [
        ['pending', null],
        ['partial', 0],
      ],
    );
  },
);

eachStorage(
  'a bucket with an hour never summarized is pending',
  async ({ call, clock, storage }) => {
    clock.now = NOW;
    const first = hourNumber(DAY0);
    await storage.saveNetworkHours(
      Array.from({ length: 24 }, (_, index) => ({
        hour: first + index,
        nodeSlots: 1,
        peak: 1,
        coveredSlots: 12,
      })).filter((row) => row.hour !== first + 5),
    );
    const body = await (
      await call(windowPath(DAY0, [DAY0 + 12 * hourMs], YESTERDAY))
    ).json();
    assert.deepEqual(
      body.history.map((bucket: Bucket) => [bucket.state, bucket.nodeSlots]),
      [
        ['pending', null],
        ['final', 12],
      ],
    );
  },
);

eachStorage(
  'a routine rollup summarizes only the hours still missing',
  async ({ storage }) => {
    await rollAll(rollupNetworkHours, storage, NOW);
    const spans: number[][] = [];
    const counted = {
      ...storage,
      onlineSlots: (since: number, until: number) => (
        spans.push([since, until]),
        storage.onlineSlots(since, until)
      ),
    };
    assert.equal(await rollupNetworkHours(counted, NOW + hourMs), 1);
    const settled = hourNumber(NOW + hourMs - 15 * 60_000);
    assert.deepEqual(spans, [[settled - 1, settled]]);
  },
);

eachStorage('window parameters are strict', async ({ call, clock }) => {
  clock.now = NOW;
  const end = (hourNumber(NOW) + 1) * hourMs;
  const floor = end - NETWORK_HISTORY.maxWindowDays * dayMs;
  const cuts = Array.from(
    { length: NETWORK_HISTORY.maxBuckets - 1 },
    (_, index) => floor + (index + 1) * hourMs,
  );
  for (const valid of [
    windowPath(floor, [], end),
    windowPath(floor, cuts, end),
    windowPath(end - hourMs, [], end),
  ])
    assert.equal((await call(valid)).status, 200, valid);
  for (const query of [
    `?start=${floor}&end=${end}&days=7`,
    `?days=7&start=${floor}&end=${end}`,
    `?end=${end}&start=${floor}`,
    `?start=${floor}`,
    `?end=${end}`,
    `?start=${floor}&end=${end}&cuts=`,
    `?start=${floor}&end=${end}&cuts=${floor}`,
    `?start=${floor}&end=${end}&cuts=${end}`,
    `?start=${floor}&end=${end}&cuts=${end - hourMs},${end - 2 * hourMs}`,
    `?start=${floor}&end=${end}&cuts=${end - hourMs},${end - hourMs}`,
    `?start=${floor}&end=${end}&cuts=0${end - hourMs}`,
    `?start=${floor + 1}&end=${end}`,
    `?start=${floor}&end=${end + hourMs}`,
    `?start=${floor - hourMs}&end=${end}`,
    `?start=${end}&end=${end}`,
    `?start=${floor}&end=${end}&cuts=${cuts.join(',')},${end - hourMs}`,
    `?start=${floor}&end=${end}&cuts=${cuts.join('%2C')}`,
    `?start=-${hourMs}&end=${end}`,
  ])
    await expectError(
      await call(`/v1/network/history${query}`),
      400,
      'INVALID_QUERY',
    );
});

eachStorage(
  'hourly rollup rows are pruned with uptime retention',
  async ({ storage }) => {
    const old = hourNumber(NOW - (UPTIME.retentionDays + 2) * dayMs);
    const row = { nodeSlots: 1, peak: 1, coveredSlots: 1 };
    await storage.saveNetworkHours([
      { hour: old, ...row },
      { hour: hourNumber(YESTERDAY), ...row },
    ]);
    await storage.pruneUptime(NOW);
    assert.deepEqual(
      (await storage.networkHours(0, hourNumber(NOW))).map((hour) => hour.hour),
      [hourNumber(YESTERDAY)],
    );
  },
);

void test('the scheduled run rolls up hours and logs one code when their table is missing', async (context) => {
  const database = await createSqliteD1();
  if (!database) return context.skip('node:sqlite unavailable');
  const storage = createD1Storage(database);
  const at = TODAY + 2 * hourMs;
  await scheduledNetwork({ DISCOVERY_DB: database }, at);
  assert.equal(
    (await storage.networkHours(0, hourNumber(at))).length,
    NETWORK_HISTORY.rollupHoursPerRun,
  );
  const warn = context.mock.method(console, 'warn', () => undefined);
  database.raw.exec('DROP TABLE discovery_network_hours');
  await scheduledNetwork({ DISCOVERY_DB: database }, at);
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments),
    [['DISCOVERY_NETWORK_ROLLUP_FAILED']],
  );
});
