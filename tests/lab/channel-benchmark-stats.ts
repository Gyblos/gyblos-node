import assert from 'node:assert/strict';

import { batchError } from '@gyblos/protocol/batch-channel';
import { ENGINE_ERROR_CODES } from '@gyblos/protocol/constants';
import { EngineError } from '@gyblos/protocol/engine';

export function failureCode(error: unknown, peer: boolean) {
  if (peer) return batchError(error).code;
  if (error instanceof EngineError)
    return Object.values(ENGINE_ERROR_CODES).find(
      (code) => code === error.code,
    );
  return undefined;
}

export interface Latency {
  first: number;
  end: number;
  tokens: number;
}

function percentiles(values: number[]) {
  values.sort((a, b) => a - b);
  return [0.5, 0.95].map((p) =>
    Math.round(values[Math.ceil(p * values.length) - 1]!),
  );
}

export function summarize(bursts: Latency[][], width: number, length: number) {
  assert.ok(bursts.length && width > 0 && length > 0);
  let elapsed = 0;
  for (const burst of bursts) {
    assert.equal(burst.length, width);
    for (const { first, end, tokens } of burst) {
      assert.equal(tokens, length);
      assert.ok(first > 0 && end >= first && Number.isFinite(end));
    }
    elapsed += Math.max(...burst.map((r) => r.end));
  }
  const results = bursts.flat();
  return {
    count: results.length,
    ttftMs: percentiles(results.map((r) => r.first)),
    totalMs: percentiles(results.map((r) => r.end)),
    tokensPerSecond:
      Math.round((10000 * length * results.length) / elapsed) / 10,
  };
}

export async function issueBurst<T>(
  width: number,
  limit: number,
  execute: (index: number) => Promise<T>,
) {
  const results: PromiseSettledResult<T>[] = [];
  let next = 0;
  let failed = false;
  async function worker() {
    while (!failed && next < width) {
      const index = next++;
      try {
        const value = await execute(index);
        results[index] = { status: 'fulfilled', value };
      } catch (reason) {
        failed = true;
        results[index] = { status: 'rejected', reason };
      }
    }
  }
  await Promise.all(Array.from({ length: limit }, worker));
  return results;
}

export function launchTimings(clock: () => number) {
  const start = clock();
  const elapsed = () => Math.round(clock() - start);
  function stage() {
    const counts = {
      started: 0,
      completed: 0,
      failed: 0,
      firstStartMs: 0,
      lastStartMs: 0,
      lastSuccessMs: 0,
      lastEndMs: 0,
    };
    async function observe<T>(run: () => Promise<T>) {
      counts.lastStartMs = elapsed();
      if (counts.started === 0) counts.firstStartMs = counts.lastStartMs;
      counts.started++;
      try {
        const value = await run();
        counts.completed++;
        counts.lastSuccessMs = elapsed();
        return value;
      } catch (error) {
        counts.failed++;
        throw error;
      } finally {
        counts.lastEndMs = elapsed();
      }
    }
    return { observe, counts };
  }
  const buyerOpen = stage();
  const sellerOpen = stage();
  const buyerHold = stage();
  const sellerHold = stage();
  const buyerDecline = stage();
  const sellerUnbilled = stage();
  const buyerStop = stage();
  const sellerRelease = stage();
  const checkpoint = stage();
  return {
    buyerOpen: buyerOpen.observe,
    sellerOpen: sellerOpen.observe,
    buyerHold: buyerHold.observe,
    sellerHold: sellerHold.observe,
    buyerDecline: buyerDecline.observe,
    sellerUnbilled: sellerUnbilled.observe,
    buyerStop: buyerStop.observe,
    sellerRelease: sellerRelease.observe,
    checkpoint: checkpoint.observe,
    report: () => ({
      buyerOpen: { ...buyerOpen.counts },
      sellerOpen: { ...sellerOpen.counts },
      buyerHold: { ...buyerHold.counts },
      sellerHold: { ...sellerHold.counts },
      buyerDecline: { ...buyerDecline.counts },
      sellerUnbilled: { ...sellerUnbilled.counts },
      buyerStop: { ...buyerStop.counts },
      sellerRelease: { ...sellerRelease.counts },
      checkpoint: { ...checkpoint.counts },
    }),
  };
}
