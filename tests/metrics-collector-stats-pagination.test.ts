import assert from 'node:assert/strict';
import test from 'node:test';

import { runAggregation } from '@gyblos/metrics-collector/aggregate';
import { createMetricsCollector } from '@gyblos/metrics-collector/app';
import {
  AGGREGATES,
  COLLECTOR_LIMITERS,
} from '@gyblos/metrics-collector/constants';
import { statsReader } from '@gyblos/metrics-collector/stats-reader';
import { createD1Storage } from '@gyblos/metrics-collector/storage-d1';

import { fakeLimiter } from './support/metrics-collector';
import { insertReceipt, NOW } from './support/metrics-collector-aggregates';
import { createCollectorD1 } from './support/metrics-collector-d1';

const ORIGIN = 'https://collector.test';
interface Answer {
  error?: string;
  from?: string;
  range?: string;
  historyAvailable?: boolean;
  before?: string;
  buyerTotals?: unknown;
  completeThrough?: string | null;
  to?: string;
  days: { day: string }[];
}

function collector(database: ReturnType<typeof createCollectorD1>, now: number) {
  return createMetricsCollector({
    storage: createD1Storage(database),
    stats: statsReader(database),
    limiters: {
      [COLLECTOR_LIMITERS.IP]: fakeLimiter(),
      [COLLECTOR_LIMITERS.NODE]: fakeLimiter(),
      [COLLECTOR_LIMITERS.GLOBAL]: fakeLimiter(),
      [COLLECTOR_LIMITERS.READ]: fakeLimiter(),
    },
    now: () => now,
  });
}
async function get(app: ReturnType<typeof collector>, path: string) {
  const response = await app.request(`${ORIGIN}${path}`);
  return { status: response.status, body: (await response.json()) as Answer };
}

void test('all-time stats paginate with limit and reassemble to the unpaginated answer', async () => {
  const database = createCollectorD1();
  insertReceipt(database);
  await runAggregation(database, NOW);
  const end = '2027-04-01';
  const app = collector(database, Date.parse(end));
  const full = await get(app, `/v1/stats/network?range=all&to=${end}`);
  assert.ok(full.body.days.length > AGGREGATES.maxRangeDays);
  const pages: string[][] = [];
  let cursor: string | undefined;
  for (;;) {
    const query = `/v1/stats/network?range=all&to=${end}&limit=${AGGREGATES.maxRangeDays}${cursor ? `&before=${cursor}` : ''}`;
    const page = await get(app, query);
    assert.equal(page.status, 200);
    assert.ok(page.body.days.length <= AGGREGATES.maxRangeDays);
    pages.push(page.body.days.map((day: { day: string }) => day.day));
    cursor = page.body.before;
    if (!cursor) break;
  }
  assert.ok(pages.length > 1);
  const assembled = pages.flat().sort();
  assert.deepEqual(
    assembled,
    full.body.days.map((day: { day: string }) => day.day).sort(),
  );
  const first = await get(
    app,
    `/v1/stats/network?range=all&to=${end}&limit=${AGGREGATES.maxRangeDays}`,
  );
  assert.equal(first.body.days.at(-1)?.day, end);
  assert.deepEqual(first.body.buyerTotals, full.body.buyerTotals);
  assert.equal(first.body.completeThrough, full.body.completeThrough);
  assert.equal(first.body.from, full.body.from);
});

void test('malformed pagination parameters answer 400', async () => {
  const database = createCollectorD1();
  const app = collector(database, NOW);
  for (const tail of [
    '&limit=0',
    '&limit=93',
    '&limit=abc',
    '&before=not-a-day',
    '&before=2026-02-30',
  ])
    assert.equal(
      (await get(app, `/v1/stats/network?range=all${tail}`)).status,
      400,
    );
});
