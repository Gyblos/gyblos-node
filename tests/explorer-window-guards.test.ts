import assert from 'node:assert/strict';
import test, { afterEach, mock } from 'node:test';

import * as collector from '@gyblos/explorer/collector';
import * as shape from '@gyblos/explorer/collector-shape';
import { NETWORKS } from '@gyblos/explorer/config';
import * as constants from '@gyblos/explorer/constants';
import type { CoverageState } from '@gyblos/explorer/constants';
import * as overview from '@gyblos/explorer/overview-activity';
import * as range from '@gyblos/explorer/range';
import * as usage from '@gyblos/explorer/usage';
import {
  AGGREGATES,
  STATS_QUERY,
  WINDOWS,
} from '@gyblos/metrics-collector/constants';

import { createCollectorD1 } from './support/metrics-collector-d1';
import { windowCollector } from './support/metrics-collector-windows';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-11-18T13:45:00Z');
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  mock.restoreAll();
});

void test('an all-time day read rejects a malformed or reversed start and never expands days', async () => {
  mock.method(Date, 'now', () => NOW);
  for (const [from, rejected] of [
    ['garbage', true],
    ['2026-11-30', true],
    ['2026-02-30', true],
    ['0001-01-01', false],
  ] as const) {
    globalThis.fetch = (async (input: string | URL) => {
      const url = new URL(input);
      return Response.json({
        range: 'all',
        historyAvailable: true,
        from,
        to: url.searchParams.get('to'),
        aggregatedAt: 1,
        days: [],
        models: [],
      });
    }) as typeof fetch;
    const result = await collector.getCompleteDays('all', NETWORKS.devnet);
    assert.equal(result.error !== null, rejected, from);
    assert.equal('dates' in result, false, from);
  }
});

void test('All starts before the collector launch so early receipts are kept', () => {
  const window = range.rollingWindow('all', NOW, 'UTC');
  assert.ok(window.start <= Date.UTC(2026, 9, 1));
  assert.equal(window.start % HOUR, 0);
  const lifetime = Reflect.get(range, 'lifetimeWindow');
  assert.equal(typeof lifetime, 'function');
  const life = lifetime(NOW);
  assert.equal(life.start, window.start);
  assert.deepEqual(life.cuts, []);
});

void test('All never asks for more buckets than the collector answers', () => {
  const later = Date.parse('2036-06-01T12:00:00Z');
  const window = range.rollingWindow('all', later, 'UTC');
  assert.ok(window.cuts.length < WINDOWS.maxBuckets);
});

void test('every window is accepted on and around the hour, with clocks a little apart', async () => {
  const zones = ['UTC', 'America/Santiago', 'Asia/Kathmandu', 'Asia/Kolkata'];
  const hour = Date.parse('2026-11-28T06:00:00Z');
  for (const now of [hour, hour - 1, hour + 1, hour + 59_000, hour + 61_000])
    for (const skew of [-30_000, 0, 30_000]) {
      const ask = windowCollector(createCollectorD1(), now + skew);
      for (const zone of zones)
        for (const days of [1, 7, 'all'] as const) {
          const query = range.windowQuery(range.rollingWindow(days, now, zone));
          assert.equal(
            (await ask(`/v1/stats/network${query}`)).status,
            200,
            `${zone} ${days} ${now} ${skew}`,
          );
        }
    }
});

void test('a bucket note says pending before it says where a partial day starts', () => {
  const now = Date.parse('2026-11-28T06:10:00Z');
  const window = range.rollingWindow(7, now, 'America/Santiago');
  const slots = range.windowSlots(window, 'America/Santiago', now);
  const note = (state: CoverageState, index: number) =>
    usage.bucketNote(state, slots[index]?.note);
  assert.equal(note('final', 0), 'from 04:00');
  assert.equal(note('pending', 0), 'pending');
  assert.equal(note('final', 1), undefined);
  assert.equal(note('partial', 7), 'so far');
});

void test('the explorer and the collector agree on the window contract', () => {
  assert.equal(constants.WINDOW.maxBuckets, WINDOWS.maxBuckets);
  assert.equal(constants.UNITS.msPerHour, AGGREGATES.hourMs);
  assert.equal(constants.WINDOW.cutSeparator, STATS_QUERY.cutSeparator);
  for (const key of ['range', 'start', 'end', 'cuts'] as const)
    assert.equal(constants.WINDOW.params[key], STATS_QUERY[key]);
});
