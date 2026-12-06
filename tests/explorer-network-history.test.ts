import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { NETWORKS } from '@gyblos/explorer/config';
import { getSellersOnlineHistory } from '@gyblos/explorer/network-history';
import {
  sellersOnlinePoints,
  sellersOnlineSummary,
} from '@gyblos/explorer/sellers-online';
import { DISCOVERY_READ_LIMITS } from '@gyblos/protocol/constants';

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ZONE = 'America/Santiago';
const NOW = Date.UTC(2026, 10, 26, 18, 45);
const SANTIAGO_MIDNIGHT = Date.UTC(2026, 10, 26, 3);

const finalDay = {
  state: 'final',
  averageOnline: 1.3993,
  peak: 2,
  nodeSlots: 403,
  coveredSlots: 288,
  expectedSlots: 288,
};
const pendingDay = {
  state: 'pending',
  averageOnline: null,
  peak: null,
  nodeSlots: null,
  coveredSlots: null,
  expectedSlots: 288,
};
const unwatchedDay = { ...finalDay, averageOnline: 1.1111, coveredSlots: 0 };
const today = {
  state: 'partial',
  averageOnline: 2,
  peak: 2,
  nodeSlots: 450,
  coveredSlots: 189,
  expectedSlots: 189,
};

interface Bucket {
  start: number;
  end: number;
}

function bucketsOf(url: string): Bucket[] {
  const params = new URL(url).searchParams;
  const points = [
    Number(params.get('start')),
    ...(params.get('cuts') ?? '').split(',').filter(Boolean).map(Number),
    Number(params.get('end')),
  ];
  return points.slice(1).map((end, index) => ({ start: points[index]!, end }));
}

function serve(
  entries: (buckets: Bucket[]) => unknown[],
  extra: Record<string, unknown> = {},
  status = 200,
) {
  const urls: string[] = [];
  globalThis.fetch = (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    const buckets = bucketsOf(url);
    const answer = {
      start: buckets[0]?.start,
      end: buckets.at(-1)?.end,
      slotMs: 300_000,
      history: entries(buckets),
      generatedAt: 1,
      ...extra,
    };
    return Promise.resolve(new Response(JSON.stringify(answer), { status }));
  };
  return urls;
}

const lastDays = (days: readonly unknown[]) => (buckets: Bucket[]) =>
  buckets.map((bucket, index) => ({
    ...bucket,
    ...(days[index - buckets.length + days.length] ?? finalDay),
  }));

const history = () => getSellersOnlineHistory(NOW, ZONE, NETWORKS.devnet);

void test('asks the discovery index for the last 90 days cut at local midnight', async () => {
  const urls = serve(lastDays([unwatchedDay, finalDay, pendingDay, today]));
  const read = await history();
  assert.equal(urls.length, 1);
  const url = new URL(urls[0]!);
  assert.equal(
    `${url.origin}${url.pathname}`,
    `${NETWORKS.devnet.discoveryUrl}/network/history`,
  );
  assert.deepEqual([...url.searchParams.keys()], ['start', 'end', 'cuts']);
  const buckets = bucketsOf(urls[0]!);
  assert.equal(buckets.length, 90);
  assert.equal(buckets.at(-1)?.start, SANTIAGO_MIDNIGHT);
  assert.equal(buckets.at(-1)?.end, Date.UTC(2026, 10, 26, 19));
  assert.equal(buckets.at(-2)?.start, SANTIAGO_MIDNIGHT - DAY);
  assert.equal(buckets[0]?.start, SANTIAGO_MIDNIGHT - 89 * DAY + HOUR);
  assert.equal(read.error, false);
  assert.deepEqual(
    read.days
      .slice(-4)
      .map((day) => [day.day, day.tick, day.state, day.averageOnline]),
    [
      ['2026-11-23', '11-23', 'final', 1.1111],
      ['2026-11-24', '11-24', 'final', 1.3993],
      ['2026-11-25', '11-25', 'pending', null],
      ['2026-11-26', '11-26', 'partial', 2],
    ],
  );
  assert.equal(read.days[0]?.day, '2026-08-29');
});

void test('in UTC the days are cut at UTC midnight', async () => {
  const urls = serve(lastDays([]));
  await getSellersOnlineHistory(NOW, 'UTC', NETWORKS.devnet);
  const buckets = bucketsOf(urls[0]!);
  assert.equal(buckets.at(-1)?.start, Date.UTC(2026, 10, 26));
  assert.equal(buckets[0]?.start, Date.UTC(2026, 10, 26) - 89 * DAY);
});

void test('an answer that does not match the asked buckets leaves the section unavailable', async () => {
  const { coveredSlots: _covered, ...missing } = finalDay;
  const shift = (buckets: Bucket[]) =>
    lastDays([])(buckets).map((entry) => ({
      ...entry,
      start: entry.start + HOUR,
    }));
  for (const [entries, extra] of [
    [lastDays([{ ...finalDay, state: 'unknown' }]), {}],
    [lastDays([{ ...finalDay, averageOnline: '1' }]), {}],
    [lastDays([{ ...finalDay, averageOnline: null }]), {}],
    [lastDays([{ ...finalDay, peak: null }]), {}],
    [lastDays([missing]), {}],
    [lastDays([{ ...finalDay, peak: -1 }]), {}],
    [lastDays([{ ...finalDay, coveredSlots: 1.5 }]), {}],
    [lastDays([{ ...finalDay, expectedSlots: 0 }]), {}],
    [lastDays([{ ...pendingDay, peak: 1 }]), {}],
    [(buckets: Bucket[]) => lastDays([])(buckets).slice(1), {}],
    [(buckets: Bucket[]) => lastDays([])(buckets).reverse(), {}],
    [shift, {}],
    [lastDays([today, finalDay]), {}],
    [lastDays([]), { history: {} }],
    [lastDays([]), { start: 0 }],
    [lastDays([]), { end: 0 }],
    [lastDays([]), { pad: 'x'.repeat(DISCOVERY_READ_LIMITS.maxResponseBytes) }],
  ] as const) {
    serve(entries, extra);
    assert.deepEqual(await history(), { days: [], error: true });
  }
  serve(lastDays([]), {}, 503);
  assert.equal((await history()).error, true);
});

void test('final days are bars, pending days are gaps and today is marked so far', async () => {
  serve(lastDays([unwatchedDay, finalDay, pendingDay, today]));
  const points = sellersOnlinePoints((await history()).days.slice(-4));
  assert.deepEqual(
    points.map(({ day, tick, value, amount }) => [day, tick, value, amount]),
    [
      ['2026-11-23', '11-23', 1.1111, 1.1111],
      ['2026-11-24', '11-24', 1.3993, 1.3993],
      ['2026-11-25', '11-25', null, null],
      ['2026-11-26', '11-26', 2, 2],
    ],
  );
  assert.deepEqual(
    points.map((point) => point.detail),
    [
      'peak 2 · no index heartbeat',
      'peak 2 · 288 of 288 slots watched',
      'pending',
      'so far · peak 2 · 189 of 189 slots watched',
    ],
  );
});

void test('a day still settling after midnight keeps the history available', async () => {
  const settling = { ...finalDay, state: 'partial' };
  serve(lastDays([settling, { ...today, expectedSlots: 1 }]));
  const read = await history();
  assert.equal(read.error, false);
  assert.deepEqual(
    read.days.slice(-2).map((day) => day.state),
    ['partial', 'partial'],
  );
});

void test('the headline averages the full days shown', async () => {
  serve(lastDays([unwatchedDay, finalDay, pendingDay, today]));
  const days = (await history()).days.slice(-4);
  assert.deepEqual(sellersOnlineSummary(days), {
    average: 1.255,
    fullDays: 2,
  });
  assert.deepEqual(sellersOnlineSummary(days.slice(2)), {
    average: null,
    fullDays: 0,
  });
});

void test('an empty past day the index did not watch is a gap, not a zero', async () => {
  const quiet = {
    ...finalDay,
    averageOnline: 0,
    peak: 0,
    nodeSlots: 0,
    coveredSlots: 0,
  };
  const watchedQuiet = { ...quiet, coveredSlots: 288 };
  serve(lastDays([watchedQuiet, quiet, finalDay]));
  const days = (await history()).days.slice(-3);
  assert.deepEqual(
    sellersOnlinePoints(days).map(({ value, detail }) => [value, detail]),
    [
      [0, 'peak 0 · 288 of 288 slots watched'],
      [null, 'no index heartbeat'],
      [1.3993, 'peak 2 · 288 of 288 slots watched'],
    ],
  );
  assert.deepEqual(sellersOnlineSummary(days), {
    average: 0.7,
    fullDays: 2,
  });
});

void test('today stays marked so far before its first heartbeat', async () => {
  const early = {
    ...today,
    averageOnline: 0,
    peak: 0,
    nodeSlots: 0,
    coveredSlots: 0,
    expectedSlots: 1,
  };
  serve(lastDays([early]));
  const point = sellersOnlinePoints((await history()).days).at(-1);
  assert.deepEqual(
    [point?.value, point?.detail],
    [null, 'so far · no index heartbeat'],
  );
});
