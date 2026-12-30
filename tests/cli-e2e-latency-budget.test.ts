import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { logChainRead, readChainLog } from './support/cli-e2e-latency';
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
  timedReads: buyerReads,
  rpcReads: buyerReads,
});

const local = (): Record<LatencyScenario, LatencySample> => ({
  free: sample(500, 0, 0),
  cold: sample(5_000, 36, 14),
  warm: sample(2_500, 8, 7),
});

void test('the timings of a CI run whose shard load slowed every answer pass, since paid answers are measured against the free answer of the same run', () => {
  assert.deepEqual(
    latencyFailures({
      free: sample(2_084, 0, 0),
      cold: sample(6_943, 36, 14),
      warm: sample(2_753, 8, 7),
    }),
    [],
  );
  assert.deepEqual(
    latencyFailures({
      free: sample(1_331, 0, 0),
      cold: sample(6_355, 36, 14),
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
  cold.cold = sample(cold.free.firstTextMs + 10_001, 36, 14);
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

void test('with seller polls kept out of the measured chats, one more chain read of any process fails', () => {
  const samples = local();
  samples.warm = sample(2_500, 9, 7);
  samples.cold = sample(5_000, 37, 14);
  assert.deepEqual(latencyFailures(samples), [
    'cold: 37 chain reads are over 36',
    'warm: 9 chain reads are over 8',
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
  samples.cold = sample(13_000, 36, 14);
  samples.warm = sample(10_000, 8, 7);
  assert.deepEqual(latencyFailures(samples), [
    'free: time to first text 8001 ms is over 8000 ms',
  ]);
});

void test('a chain read that neither the buyer nor a seller logged fails', () => {
  const samples = local();
  samples.warm = { ...sample(2_500, 8, 7), sellerReads: 0 };
  assert.deepEqual(latencyFailures(samples), [
    "warm: 8 chain reads are not the buyer's 7 plus the sellers' 0",
  ]);
});

void test('a logged chain read the chain never counted fails', () => {
  const samples = local();
  samples.warm = { ...sample(2_500, 8, 7), sellerReads: 2 };
  assert.deepEqual(latencyFailures(samples), [
    "warm: 8 chain reads are not the buyer's 7 plus the sellers' 2",
  ]);
});

void test('a chain read that is still waiting to be sent is not in the log yet', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-chain-log-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const log = join(directory, 'reads.log');
  const waiting = logChainRead(log, 'getSlot', 50);
  assert.equal(await readChainLog(log), '');
  await waiting;
  assert.equal(await readChainLog(log), 'untimed getSlot\n');
});

void test('a chain read aborted while it waits to be sent is never in the log', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-chain-log-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const log = join(directory, 'reads.log');
  const ended = new AbortController();
  const waiting = logChainRead(log, 'getSlot', 50, ended.signal);
  ended.abort();
  await waiting;
  assert.equal(await readChainLog(log), '');
});
