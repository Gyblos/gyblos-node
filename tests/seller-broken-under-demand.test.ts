import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { OFFER_LIFETIME_MS } from '@gyblos/core/constants';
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
const MODEL = { name: 'synthetic', digest: 'synthetic', contextTokens: 2048 };
const STEP_MS = 250;
const BREAKS_S = 200;
const LISTED_S = 30;

const after = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));
const aborted = (signal: AbortSignal) =>
  new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('cancelled')), {
      once: true,
    });
  });
async function flush() {
  for (let turn = 0; turn < 5; turn++)
    await new Promise((resolve) => setImmediate(resolve));
}

async function breaking(
  t: TestContext,
  { limit, buyers, errorMs }: Record<'limit' | 'buyers' | 'errorMs', number>,
) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const start = Date.now();
  const second = () => (Date.now() - start) / 1000;
  const broken = () => second() >= BREAKS_S;
  let lost = 0;
  const engine: Engine = {
    describe: async () => MODEL,
    capabilities: () => ({
      reportsUsage: true,
      logprobs: false,
      cancellable: true,
      recountable: true,
      modelIdentity: MODEL_IDENTITIES.DIGEST,
    }),
    generate: async ({ onFragment }) => {
      for (let spent = 0; spent < 20; spent++) {
        if (broken()) {
          lost++;
          await after(errorMs);
          throw new Error('synthetic engine failure');
        }
        await after(1000);
        await onFragment?.();
      }
      return RESULT;
    },
  };
  const offer = observeControlReadiness(
    engine,
    start + OFFER_LIFETIME_MS,
    Date.now,
    {
      model: MODEL,
      check: async (signal) => {
        const failing = broken();
        await Promise.race([after(failing ? errorMs : 3000), aborted(signal)]);
        if (failing) throw new Error('synthetic engine failure');
        return { model: MODEL, offerExpiresAt: Date.now() + OFFER_LIFETIME_MS };
      },
    },
    { perOffer: limit, slots: new GenerationSlots(limit) },
  );
  offer.start(async () => {});
  const next = Array.from({ length: buyers }, () => 0);
  const asking = next.map(() => false);
  let last = 0;
  while (second() < BREAKS_S * 2) {
    for (const [buyer, at] of next.entries()) {
      if (asking[buyer] || Date.now() < at) continue;
      const listed = offer.readiness().validUntil > Date.now();
      const hold = listed ? offer.reserve() : undefined;
      if (!hold) {
        next[buyer] = Date.now() + 1750;
        continue;
      }
      asking[buyer] = true;
      void hold.engine
        .generate({ prompt: 'x', maxTokens: 1 })
        .catch(() => undefined)
        .finally(() => {
          hold.release();
          asking[buyer] = false;
          next[buyer] = Date.now() + 5000;
        });
    }
    t.mock.timers.tick(STEP_MS);
    await flush();
    if (offer.readiness().validUntil > Date.now()) last = second();
  }
  await offer.stop();
  t.mock.timers.reset();
  return { listed: last - BREAKS_S, lost };
}

for (const demand of [
  { limit: 2, buyers: 4, errorMs: 2000 },
  { limit: 2, buyers: 8, errorMs: 2000 },
  { limit: 4, buyers: 16, errorMs: 2000 },
  { limit: 4, buyers: 16, errorMs: 200 },
])
  void test(`an engine that fails every answer closes its seller soon: ${JSON.stringify(demand)}`, async (t) => {
    const { listed, lost } = await breaking(t, demand);
    t.diagnostic(`listed ${listed} s, ${lost} questions failed`);
    assert.ok(listed <= LISTED_S, `still listed after ${listed} s`);
  });
