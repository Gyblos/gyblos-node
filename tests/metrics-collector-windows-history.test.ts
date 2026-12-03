import assert from 'node:assert/strict';
import test from 'node:test';

import { runAggregation } from '@gyblos/metrics-collector/aggregate';
import type { NetworkStats } from '@gyblos/metrics-collector/stats';
import type { NetworkWindowStats } from '@gyblos/metrics-collector/stats-window';

import { DEVNET_CHAIN } from './support/metrics-collector';
import {
  DAY,
  DAY_START,
  HOUR,
  insertReceipt,
} from './support/metrics-collector-aggregates';
import { createCollectorD1 } from './support/metrics-collector-d1';
import {
  MINUTE,
  windowCollector,
  windowQuery,
} from './support/metrics-collector-windows';

const network = (query: string) => `/v1/stats/network?${query}`;
const NOW = DAY_START + 30 * HOUR + 20 * MINUTE;

void test('a window names the capture start, so a baseline that begins before it is never read as complete', async () => {
  const database = createCollectorD1();
  insertReceipt(database, { receivedAt: DAY_START + 5 * HOUR });
  await runAggregation(database, NOW, DEVNET_CHAIN);
  const get = windowCollector(database, NOW);

  const straddling = await get<NetworkWindowStats>(
    network(windowQuery(DAY_START - 24 * HOUR, DAY_START + 24 * HOUR)),
  );

  assert.equal(straddling.body.historyStart, DAY_START);
  assert.ok(straddling.body.start < straddling.body.historyStart!);
  assert.deepEqual(
    straddling.body.buckets.map((bucket) => bucket.coverage),
    ['final'],
  );
});

void test('receipts disputed before the first headline receipt leave the same days unknown in window and day answers', async () => {
  const database = createCollectorD1();
  insertReceipt(database, {
    status: 'disputed',
    receivedAt: DAY_START - 20 * HOUR,
  });
  insertReceipt(database, { receivedAt: DAY_START + HOUR });
  await runAggregation(database, NOW, DEVNET_CHAIN);
  const get = windowCollector(database, NOW);
  const previousDay = new Date(DAY_START - 24 * HOUR)
    .toISOString()
    .slice(0, 10);

  const daily = await get<NetworkStats>(
    network(`from=${previousDay}&to=${DAY}`),
  );
  const windowed = await get<NetworkWindowStats>(
    network(
      windowQuery(DAY_START - 24 * HOUR, DAY_START + 24 * HOUR, [DAY_START]),
    ),
  );

  assert.deepEqual(
    windowed.body.buckets.map((bucket) => bucket.coverage),
    daily.body.days.map((day) => day.coverage.state),
  );
  assert.equal(windowed.body.buckets[0]!.coverage, 'unknown');
  assert.equal(windowed.body.buckets[0]!.free!.requests.headline, 0);
  assert.equal(windowed.body.buckets[0]!.free!.requests.disputed, 1);
});
