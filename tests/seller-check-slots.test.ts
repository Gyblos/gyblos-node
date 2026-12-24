import assert from 'node:assert/strict';
import test from 'node:test';

import { GenerationSlots } from '@gyblos/core/generation-slots';
import { observeControlReadiness } from '@gyblos/node/control-readiness';
import {
  ENGINE_DONE_REASONS,
  MODEL_IDENTITIES,
} from '@gyblos/protocol/constants';
import type { Engine, EngineResult } from '@gyblos/protocol/engine';

const RESULT: EngineResult = {
  text: 'answer',
  finishReason: ENGINE_DONE_REASONS.STOP,
  usage: {
    inputTokens: 1,
    outputTokens: 1,
    totalDurationNs: 0,
    loadDurationNs: 0,
    inputDurationNs: 0,
    outputDurationNs: 0,
  },
};
for (const limit of [1, 2])
  void test(`renewal checks count against the seller limit of ${limit} across offers`, async (t) => {
    let now = 10_000;
    let running = 0;
    let most = 0;
    const finish: (() => void)[] = [];
    const call = async () => {
      running++;
      most = Math.max(most, running);
      await new Promise<void>((resolve) => finish.push(resolve));
      running--;
    };
    const model = {
      name: 'synthetic',
      digest: 'synthetic',
      contextTokens: 2048,
    };
    const engine: Engine = {
      describe: async () => model,
      capabilities: () => ({
        reportsUsage: true,
        logprobs: false,
        cancellable: true,
        recountable: true,
        modelIdentity: MODEL_IDENTITIES.DIGEST,
      }),
      generate: async () => {
        await call();
        return RESULT;
      },
    };
    const slots = new GenerationSlots(limit);
    const offers = Array.from({ length: 3 }, () =>
      observeControlReadiness(
        engine,
        now + 1000,
        () => now,
        {
          model,
          renewBeforeMs: 100,
          tickMs: 60_000,
          timeoutMs: 60_000,
          check: async () => {
            await call();
            return { model, offerExpiresAt: now + 1000 };
          },
        },
        { perOffer: limit, slots },
      ),
    );
    const work = Array.from({ length: limit }, () =>
      offers[0]!.reserve()!.engine.generate({ prompt: 'x', maxTokens: 1 }),
    );
    now += 950;
    const ticks = offers.slice(1).map((offer) => offer.tick());
    await new Promise((resolve) => setImmediate(resolve));
    const seen = most;
    while (finish.length) finish.shift()!();
    await Promise.all([...work, ...ticks]);
    for (const offer of offers) await offer.stop();
    assert.equal(seen, limit);
  });
