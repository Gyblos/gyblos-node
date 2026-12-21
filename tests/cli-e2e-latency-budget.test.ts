import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  latencyFailures,
  type LatencySample,
  type LatencyScenario,
} from './support/cli-e2e-latency-budget';

const sample = (
  firstTextMs: number,
  chainReads: number,
  buyerReads: number,
): LatencySample => ({
  firstTextMs,
  derivedFirstTextMs: firstTextMs,
  chainReads,
  buyerReads,
  sellerReads: chainReads - buyerReads,
  wallMs: 10_000,
  timedReads: buyerReads,
  rpcReads: buyerReads,
});

const local = (): Record<LatencyScenario, LatencySample> => ({
  free: sample(500, 0, 0),
  cold: sample(5_000, 42, 14),
  warm: sample(2_500, 8, 7),
});

void test('the timings of a CI run whose shard load slowed every answer pass, since paid answers are measured against the free answer of the same run', () => {
  assert.deepEqual(
    latencyFailures({
      free: sample(2_084, 0, 0),
      cold: sample(6_943, 49, 14),
      warm: sample(2_753, 12, 7),
    }),
    [],
  );
  assert.deepEqual(
    latencyFailures({
      free: sample(1_331, 0, 0),
      cold: sample(6_355, 49, 14),
      warm: sample(2_978, 8, 7),
    }),
    [],
  );
  assert.deepEqual(latencyFailures(local()), []);
});

void test('a paid answer that waits longer past the free answer of its run than its budget fails', () => {
  const warm = local();
  warm.warm = sample(warm.free.firstTextMs + 4_001, 8, 7);
  assert.deepEqual(latencyFailures(warm), [
    'warm: time to first text 4501 ms is over the free answer of the same run (500 ms) plus 4000 ms',
  ]);
  const cold = local();
  cold.cold = sample(cold.free.firstTextMs + 10_001, 42, 14);
  assert.deepEqual(latencyFailures(cold), [
    'cold: time to first text 10501 ms is over the free answer of the same run (500 ms) plus 10000 ms',
  ]);
});

void test('a warm answer that is not faster than the cold answer that opened its channel fails', () => {
  const samples = local();
  samples.free = sample(1_500, 0, 0);
  samples.warm = sample(5_000, 8, 7);
  assert.deepEqual(latencyFailures(samples), [
    'warm: time to first text 5000 ms is not below the cold answer (5000 ms)',
  ]);
});

void test('one more buyer chain read inside the request fails even when the total of every process stays within its budget', () => {
  const samples = local();
  samples.warm = sample(2_500, 8, 8);
  assert.deepEqual(latencyFailures(samples), [
    'warm: the buyer made 8 chain reads inside the request, over 7',
  ]);
});

void test('the total chain reads of every process keep their budget, with room for one seller poll inside the warm ask', () => {
  const samples = local();
  samples.warm = sample(2_500, 14, 7);
  assert.deepEqual(latencyFailures(samples), []);
  samples.warm = sample(2_500, 15, 7);
  samples.cold = sample(5_000, 53, 14);
  assert.deepEqual(latencyFailures(samples), [
    'cold: 53 chain reads are over 52',
    'warm: 15 chain reads are over 14',
  ]);
});

void test('a chain read that rpc-read misses and a missing or inconsistent first text fail', () => {
  const samples = local();
  samples.cold = { ...samples.cold, rpcReads: 13 };
  samples.free = { ...samples.free, firstTextMs: Number.NaN };
  assert.deepEqual(latencyFailures(samples), [
    'free: firstTextMs NaN ms is not the total minus generation and close (500 ms)',
    'cold: rpc-read counts 13 of 14 chain reads made inside the request',
  ]);
});

void test('a fixed wait added to every answer still fails at the loose ceiling of the free answer', () => {
  const samples = local();
  samples.free = sample(8_001, 0, 0);
  samples.cold = sample(13_000, 42, 14);
  samples.warm = sample(10_000, 8, 7);
  assert.deepEqual(latencyFailures(samples), [
    'free: time to first text 8001 ms is over 8000 ms',
  ]);
});

void test('the buyer read budget counts only the reads made inside the request', () => {
  const samples = local();
  samples.warm = { ...sample(2_500, 8, 7), buyerReads: 20 };
  assert.deepEqual(latencyFailures(samples), []);
});
