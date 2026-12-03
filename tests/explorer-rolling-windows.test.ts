import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import * as collector from '@gyblos/explorer/collector';
import { NETWORKS } from '@gyblos/explorer/config';
import { queryHref, readQuery } from '@gyblos/explorer/paging';
import * as range from '@gyblos/explorer/range';
import { runAggregation } from '@gyblos/metrics-collector/aggregate';

import { DEVNET_CHAIN } from './support/metrics-collector';
import { insertReceipt } from './support/metrics-collector-aggregates';
import { createCollectorD1 } from './support/metrics-collector-d1';
import { windowCollector } from './support/metrics-collector-windows';

const HOUR = 3_600_000;
const SANTIAGO = 'America/Santiago';
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

void test('24h is the last 24 hours on the hour grid and includes the hour in progress', () => {
  const now = Date.parse('2026-11-28T06:10:00Z');
  const window = range.rollingWindow(1, now, SANTIAGO);
  assert.equal(window.end, Date.parse('2026-11-28T07:00:00Z'));
  assert.equal(window.start, window.end - 24 * HOUR);
  assert.equal(window.cuts.length, 23);
  assert.ok(window.cuts.every((cut) => cut % HOUR === 0));
  const slots = range.windowSlots(window, SANTIAGO, now);
  assert.equal(slots.length, 24);
  assert.equal(slots.at(-1)?.day, '2026-11-28 03:00');
  assert.equal(slots.at(-1)?.note, 'so far');
  assert.ok(slots.some((slot) => slot.day === '2026-11-28 00:00'));
  assert.equal(range.displayRange(1), 'last 24 hours');
});

void test('7d cuts at local midnights, with a partial first and last local day', () => {
  const now = Date.parse('2026-11-28T06:10:00Z');
  const window = range.rollingWindow(7, now, SANTIAGO);
  assert.equal(window.start, window.end - 7 * 24 * HOUR);
  assert.deepEqual(
    window.cuts.map((cut) => new Date(cut).toISOString()),
    [22, 23, 24, 25, 26, 27, 28].map((day) => `2026-11-${day}T03:00:00.000Z`),
  );
  const slots = range.windowSlots(window, SANTIAGO, now);
  assert.equal(slots.length, 8);
  assert.equal(slots[0]?.day, '2026-11-21');
  assert.equal(slots[0]?.note, 'from 04:00');
  assert.equal(slots.at(-1)?.day, '2026-11-28');
  assert.equal(slots.at(-1)?.note, 'so far');
});

void test('a local day across a daylight-saving change keeps its real length', () => {
  const now = Date.parse('2026-11-04T12:30:00Z');
  const zone = 'America/New_York';
  const slots = range.windowSlots(range.rollingWindow(7, now, zone), zone, now);
  const fallBack = slots.find((slot) => slot.day === '2026-11-01');
  assert.ok(fallBack);
  assert.equal(fallBack.end - fallBack.start, 25 * HOUR);
});

void test('a zone off the hour grid cuts its days at the whole hour holding local midnight', () => {
  const now = Date.parse('2026-11-28T06:10:00Z');
  const zone = 'Asia/Kathmandu';
  const window = range.rollingWindow(7, now, zone);
  assert.ok(window.cuts.length > 0);
  assert.ok(
    window.cuts.every((cut) =>
      new Date(cut).toISOString().endsWith('T18:00:00.000Z'),
    ),
  );
  const labels = range.windowSlots(window, zone, now).map((slot) => slot.day);
  assert.equal(new Set(labels).size, labels.length);
  assert.equal(labels.at(-1), '2026-11-28');
});

void test('the previous window has the same length and ends where the range starts', () => {
  const now = Date.parse('2026-11-28T06:10:00Z');
  const window = range.rollingWindow(7, now, SANTIAGO);
  const previous = range.previousWindow(window);
  assert.equal(previous.end, window.start);
  assert.equal(previous.end - previous.start, window.end - window.start);
  assert.equal(
    range.windowQuery(previous),
    `?start=${previous.start}&end=${previous.end}`,
  );
  assert.match(
    range.windowQuery(window),
    new RegExp(
      `^\\?start=${window.start}&end=${window.end}&cuts=\\d+(,\\d+)*$`,
    ),
  );
  const all = range.rollingWindow('all', now, SANTIAGO);
  assert.ok(range.windowQuery(all).startsWith('?range=all&start='));
});

void test('the collector accepts every window the explorer asks for', async () => {
  const now = Date.parse('2026-11-28T06:10:00Z');
  const ask = windowCollector(createCollectorD1(), now);
  for (const days of [1, 7, 30, 'all'] as const)
    for (const zone of [SANTIAGO, 'UTC', 'Asia/Kathmandu', 'Asia/Kolkata']) {
      const window = range.rollingWindow(days, now, zone);
      for (const resource of ['network', 'chain'])
        assert.equal(
          (await ask(`/v1/stats/${resource}${range.windowQuery(window)}`))
            .status,
          200,
          `${resource} ${days} ${zone}`,
        );
      assert.equal(
        (await ask(`/v1/stats/models${range.windowQuery(window, false)}`))
          .status,
        200,
      );
      assert.equal(
        (
          await ask(
            `/v1/stats/network${range.windowQuery(range.previousWindow(window))}`,
          )
        ).status,
        200,
      );
    }
});

void test('a request received today shows in the last 24 hours', async () => {
  const now = Date.parse('2026-11-28T06:10:00Z');
  const database = createCollectorD1();
  insertReceipt(database, { receivedAt: Date.parse('2026-11-28T05:20:00Z') });
  await runAggregation(database, now, DEVNET_CHAIN);
  const ask = windowCollector(database, now);
  globalThis.fetch = (async (input: string | URL) => {
    const url = new URL(input);
    const answer = await ask(`/v1${url.pathname.split('/v1')[1]}${url.search}`);
    return Response.json(answer.body, { status: answer.status });
  }) as typeof fetch;
  const window = range.rollingWindow(1, now, SANTIAGO);
  const slots = range.windowSlots(window, SANTIAGO, now);
  const network = await collector.getWindowNetwork(
    window,
    slots,
    true,
    NETWORKS.devnet,
  );
  assert.ok(network);
  const today = network.days.find((row) => row.day === '2026-11-28 02:00');
  assert.equal(today?.free?.requests.headline, 1);
  assert.equal(network.days.length, 24);
});

void test('the old closed flag is ignored and never written', () => {
  const query = readQuery({ closed: '1', range: '7' }, '/stats');
  assert.equal('closed' in query, false);
  assert.ok(!queryHref(query).includes('closed'));
});
