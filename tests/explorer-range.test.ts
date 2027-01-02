import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  dailyChain,
  dailyPayouts,
  parseChainStats,
} from '@gyblos/explorer/chain-shape';
import { listedSeller } from '@gyblos/explorer/discovery-shape';
import { rollingWindow } from '@gyblos/explorer/range';

void test('a malformed offer price is rejected where the index is read', async () => {
  const listed = (price: string) =>
    listedSeller({
      catalog: {
        record: {
          nodeId: 'n',
          owner: 'o',
          models: [
            {
              modelId: 'm',
              variant: null,
              quantization: null,
              contextTokens: 1,
              pricing: { inputAtomicPerMtok: price, outputAtomicPerMtok: '0' },
            },
          ],
        },
      },
    });
  for (const raw of ['', '  ', '-2', '1.4', '0x10', 'unavailable'])
    await assert.rejects(listed(raw), { name: 'SourceShapeError' }, raw);
  assert.equal((await listed('0')).models[0]?.pricing.inputAtomicPerMtok, '0');
});

void test('model labels name a recognized lab, else the id publisher or Unknown', async () => {
  const { modelIdentity, UNKNOWN_LAB } =
    await import('@gyblos/protocol/model-family');
  assert.equal(modelIdentity('qwen3-0.6b').lab, 'Alibaba · Qwen');
  assert.equal(
    modelIdentity('deepseek-ai/DeepSeek-R1-Distill-Qwen-7B').lab,
    'DeepSeek',
  );
  assert.equal(modelIdentity('acme/metadata-analyzer').lab, 'acme');
  assert.equal(modelIdentity('custom-local-model').lab, UNKNOWN_LAB);
  assert.equal(modelIdentity('acme/').lab, UNKNOWN_LAB);
  assert.equal(modelIdentity('unsloth/Qwen3-8B-GGUF').lab, 'Alibaba · Qwen');
});

const DAY_MS = 86_400_000;
const bucketsOf = (dates: readonly string[]) =>
  dates.map((day) => ({
    start: Date.parse(day),
    end: Date.parse(day) + DAY_MS,
    gyblosClaimed: null,
  }));
const chainOf = (
  dates: readonly string[],
  index: Record<string, unknown>,
  aggregatedAt: number | null = null,
) => ({
  ...parseChainStats(
    { aggregatedAt, index },
    bucketsOf(dates),
    dates.map((day) => ({ day })),
  ),
  error: null,
});

void test('zero payouts require an indexed bucket', () => {
  const dates = ['2026-11-17', '2026-11-18'];
  const chain = chainOf(dates, {
    backfillDone: true,
    historyFloorMs: Date.parse('2026-11-17'),
    updatedAt: Date.parse('2026-11-18'),
  });
  const stale = dailyPayouts(dates, chain);
  assert.equal(stale.complete, false);
  assert.deepEqual(stale.points, [0n, null]);
  assert.equal(stale.total, 0n);
  const fresh = dailyPayouts(dates, {
    ...chain,
    indexedAt: Date.parse('2026-11-19'),
  });
  assert.equal(fresh.complete, true);
  assert.deepEqual(fresh.points, [0n, 0n]);
});

void test('a bucket still in progress counts as indexed once the index ran within its interval', () => {
  const dates = ['2026-11-17', '2026-11-18'];
  const readAt = Date.parse('2026-11-18T12:00:00Z');
  const index = (updatedAt: number) =>
    chainOf(
      dates,
      {
        backfillDone: true,
        historyFloorMs: Date.parse('2026-11-17'),
        updatedAt,
      },
      readAt,
    );
  assert.deepEqual(dailyPayouts(dates, index(readAt - 5 * 60_000)).points, [
    0n,
    0n,
  ]);
  assert.deepEqual(dailyPayouts(dates, index(readAt - 60 * 60_000)).points, [
    0n,
    null,
  ]);
});

void test('an empty day before the chain history floor stays unknown', () => {
  const dates = ['2026-10-31', '2026-11-01'];
  const read = (floor: { historyFloorMs?: number }) =>
    chainOf(dates, {
      backfillDone: true,
      updatedAt: Date.parse('2026-11-03'),
      ...floor,
    });
  const covered = read({ historyFloorMs: Date.parse(dates[1]!) });
  assert.deepEqual(dailyPayouts(dates, covered), {
    complete: false,
    points: [null, 0n],
    total: 0n,
  });
  assert.deepEqual(
    dailyChain(covered).map((row) => row.settled),
    [null, 0n],
  );
  const legacy = read({});
  assert.deepEqual(dailyPayouts(dates, legacy).points, [null, null]);
  assert.deepEqual(
    dailyChain(legacy).map((row) => row.settled),
    [null, null],
  );
});

void test('lifetime activity begins at the first captured bucket', async () => {
  const { firstShown } = await import('@gyblos/explorer/overview-activity');
  const row = (coverage: 'unknown' | 'final' | 'partial') => ({
    day: coverage,
    coverage,
    free: null,
    paid: null,
    observed: null,
    demand: [],
  });
  assert.equal(firstShown([row('unknown'), row('unknown')], []), 0);
  assert.equal(
    firstShown([row('unknown'), row('final'), row('partial')], []),
    1,
  );
});

void test('every range ends with the hour in progress', () => {
  const now = Date.parse('2026-11-24T00:01:00Z');
  for (const days of [1, 7, 30, 'all'] as const)
    assert.equal(
      new Date(rollingWindow(days, now, 'UTC').end).toISOString(),
      '2026-11-24T01:00:00.000Z',
    );
});
