import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { NETWORKS } from '@gyblos/explorer/config';
import { getSellersOnlineHistory } from '@gyblos/explorer/network-history';
import {
  rollingWindow,
  windowSlots,
  type RangeDays,
} from '@gyblos/explorer/range';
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

const slotsOf = (days: RangeDays, zone = ZONE) =>
  windowSlots(rollingWindow(days, NOW, zone), zone, NOW);
const history = (days: RangeDays = 7) =>
  getSellersOnlineHistory(slotsOf(days), NETWORKS.devnet);

void test('asks the discovery index for exactly the slots of the page range', async () => {
  const urls = serve(lastDays([unwatchedDay, finalDay, pendingDay, today]));
  const slots = slotsOf(7);
  const read = await history();
  assert.equal(urls.length, 1);
  const url = new URL(urls[0]!);
  assert.equal(
    `${url.origin}${url.pathname}`,
    `${NETWORKS.devnet.discoveryUrl}/network/history`,
  );
  assert.deepEqual([...url.searchParams.keys()], ['start', 'end', 'cuts']);
  assert.deepEqual(
    bucketsOf(urls[0]!),
    slots.map(({ start, end }) => ({ start, end })),
  );
  assert.equal(bucketsOf(urls[0]!).at(-1)?.start, SANTIAGO_MIDNIGHT);
  assert.equal(read.error, false);
  assert.equal(read.readings.length, slots.length);
  assert.deepEqual(read.readings.slice(-4), [
    { value: 1.1111 },
    { value: 1.3993 },
    { value: null, note: 'pending' },
    { value: 2, note: 'so far' },
  ]);
});

void test('the last 24 hours are read hour by hour', async () => {
  const urls = serve(lastDays([]));
  const read = await history(1);
  assert.equal(bucketsOf(urls[0]!).length, 24);
  assert.equal(read.readings.length, 24);
});

void test('slots older than the index keeps are gaps and are not asked for', async () => {
  const urls = serve(lastDays([]));
  const start = NOW - 200 * DAY;
  const old = { start, end: start + DAY, day: 'old', tick: 'old', band: '' };
  const slots = [old, ...slotsOf(7)];
  const read = await getSellersOnlineHistory(slots, NETWORKS.devnet);
  assert.equal(bucketsOf(urls[0]!).length, slots.length - 1);
  assert.deepEqual(read.readings[0], { value: null, note: 'not recorded' });
  assert.equal(read.readings.length, slots.length);
  const none = await getSellersOnlineHistory([], NETWORKS.devnet);
  assert.deepEqual(none, { readings: [], error: false });
  assert.equal(urls.length, 1);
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
    assert.deepEqual(await history(), { readings: [], error: true });
  }
  serve(lastDays([]), {}, 503);
  assert.equal((await history()).error, true);
});

void test('a day still settling after midnight keeps the history available', async () => {
  const settling = { ...finalDay, state: 'partial' };
  serve(lastDays([settling, { ...today, expectedSlots: 1 }]));
  const read = await history();
  assert.equal(read.error, false);
  assert.deepEqual(
    read.readings.slice(-2).map((reading) => reading.note),
    ['so far', 'so far'],
  );
});

void test('an empty day the index did not watch is a gap, not a zero', async () => {
  const quiet = {
    ...finalDay,
    averageOnline: 0,
    peak: 0,
    nodeSlots: 0,
    coveredSlots: 0,
  };
  serve(lastDays([{ ...quiet, coveredSlots: 288 }, quiet, finalDay]));
  assert.deepEqual((await history()).readings.slice(-3), [
    { value: 0 },
    { value: null, note: 'no index heartbeat' },
    { value: 1.3993 },
  ]);
  serve(lastDays([{ ...quiet, state: 'partial', expectedSlots: 1 }]));
  assert.deepEqual((await history()).readings.at(-1), {
    value: null,
    note: 'no index heartbeat',
  });
});
