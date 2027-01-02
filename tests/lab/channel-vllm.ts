import assert from 'node:assert/strict';
import { test } from 'node:test';

import { observeControlReadiness } from '@gyblos/node/control-readiness';
import { sellerCapacity, sellerLimits } from '@gyblos/node/node-config-limits';

import { localVllm } from './channel-engines';

void test(
  'C03 vLLM runs repeated bounded bursts through the OpenAI adapter',
  { timeout: 180000 },
  async (t) => {
    const n = 8;
    const engine = localVllm();
    await engine.describe();
    const { slots, perOffer } = sellerCapacity(
      sellerLimits({ maxConcurrentRequests: n }),
    );
    assert.ok(slots);
    const live = observeControlReadiness(
      engine,
      Date.now() + 180000,
      Date.now,
      undefined,
      { slots, perOffer },
    );
    t.after(() => live.stop());
    const samples: number[] = [];
    const baseline = process.memoryUsage().heapUsed;
    let peak = baseline;
    for (let round = 0; round < 10; round++) {
      const calls = Array.from({ length: n }, (_, i) => {
        const place = live.reserve();
        assert.ok(place);
        const start = performance.now();
        return place.engine
          .generate({
            prompt: 'Say the word blue ' + String(round * n + i),
            maxTokens: 12,
            signal: t.signal,
          })
          .then((result) => {
            assert.ok(result.text.trim().length > 0);
            assert.ok(result.usage.outputTokens > 0);
            samples.push(performance.now() - start);
          });
      });
      assert.ok(slots.full);
      assert.equal(live.reserve(), undefined);
      await Promise.all(calls);
      assert.ok(!slots.full);
      peak = Math.max(peak, process.memoryUsage().heapUsed);
    }
    assert.equal(samples.length, 80);
    samples.sort((a, b) => a - b);
    const quantile = (p: number) =>
      Math.round(samples[Math.ceil(p * samples.length) - 1]!);
    t.diagnostic(
      JSON.stringify({
        requests: samples.length,
        width: n,
        p50: quantile(0.5),
        p95: quantile(0.95),
        p99: quantile(0.99),
        heapGrowth: peak - baseline,
      }),
    );
    assert.ok(peak - baseline < 64 * 1024 * 1024);
  },
);
