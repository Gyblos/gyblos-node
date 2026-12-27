import assert from 'node:assert/strict';
import test from 'node:test';

import { OFFER_LIFETIME_MS } from '@gyblos/core/constants';
import { GenerationSlots } from '@gyblos/core/generation-slots';
import { observeControlReadiness } from '@gyblos/node/control-readiness';
import {
  retrySellerOffers,
  type PendingSellerOffer,
} from '@gyblos/node/seller-offers';
import {
  ENGINE_DONE_REASONS,
  FREE_EXECUTION_CODES,
  MODEL_IDENTITIES,
} from '@gyblos/protocol/constants';
import type { Engine, EngineResult } from '@gyblos/protocol/engine';

import { batchDeferred } from './support/batch-deferred';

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
const model = { name: 'synthetic', digest: 'synthetic', contextTokens: 2048 };
const capabilities = {
  reportsUsage: true,
  logprobs: false,
  cancellable: true,
  recountable: true,
  modelIdentity: MODEL_IDENTITIES.DIGEST,
};
const flush = async () => {
  for (let turn = 0; turn < 4; turn++)
    await new Promise((resolve) => setImmediate(resolve));
};
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * below);
  };
}

for (const limit of [1, 2, 5, 16])
  void test(`in any order of endings, no slot leaks and the engine never gets more than ${limit}`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    let steps = 0;
    for (let seed = 1; seed <= 25; seed++) {
      const pick = random(seed * 7919 + limit);
      const slots = new GenerationSlots(limit);
      const live = new Set<{ end: (error?: Error) => void }>();
      let most = 0;
      const work = (signal: AbortSignal | undefined, stubborn: boolean) =>
        new Promise<void>((resolve, reject) => {
          const job = {
            end(error?: Error) {
              live.delete(job);
              if (error) reject(error);
              else resolve();
            },
          };
          live.add(job);
          most = Math.max(most, live.size);
          if (!stubborn)
            signal?.addEventListener('abort', () => job.end(new Error('cut')), {
              once: true,
            });
        });
      const offers = Array.from({ length: 1 + pick(3) }, () => {
        const engine: Engine = {
          describe: async () => model,
          capabilities: () => capabilities,
          generate: async ({ signal }) => {
            await work(signal, pick(3) === 0);
            return RESULT;
          },
        };
        const offer = observeControlReadiness(
          engine,
          Date.now() + OFFER_LIFETIME_MS,
          Date.now,
          {
            model,
            check: async (signal) => {
              await work(signal, pick(3) === 0);
              return { model, offerExpiresAt: Date.now() + OFFER_LIFETIME_MS };
            },
          },
          { perOffer: limit, slots },
        );
        offer.start(async () => {});
        return offer;
      });
      const holds: ReturnType<(typeof offers)[number]['reserve']>[] = [];
      const cuts: AbortController[] = [];
      for (let step = 0; step < 300; step++) {
        steps++;
        const action = pick(8);
        if (action <= 1) {
          const hold = offers[pick(offers.length)]!.reserve();
          if (hold) holds.push(hold);
        } else if (action === 2 && holds.length) {
          holds.splice(pick(holds.length), 1)[0]!.release();
        } else if (action <= 4 && holds.length) {
          const hold = holds.splice(pick(holds.length), 1)[0]!;
          const cut = new AbortController();
          if (pick(6) === 0) cut.abort();
          cuts.push(cut);
          void hold.engine
            .generate({ prompt: 'x', maxTokens: 1, signal: cut.signal })
            .catch(() => {})
            .finally(() => {
              hold.release();
              hold.release();
            });
        } else if (action === 5 && cuts.length) {
          const reason = Object.assign(new Error('deadline'), {
            code: FREE_EXECUTION_CODES.TIMEOUT,
          });
          cuts
            .splice(pick(cuts.length), 1)[0]!
            .abort(pick(2) ? reason : undefined);
        } else if (action === 6 && live.size) {
          [...live][pick(live.size)]!.end(
            pick(3) === 0 ? new Error('engine 503') : undefined,
          );
        } else t.mock.timers.tick(1000 * (1 + pick(20)));
        await flush();
        assert.ok(live.size <= limit, `seed ${seed} step ${step}`);
      }
      assert.ok(most <= limit);
      for (const hold of holds) hold!.release();
      for (let round = 0; round < 60; round++) {
        for (const job of [...live]) job.end();
        await flush();
        t.mock.timers.tick(10_000);
        await flush();
      }
      for (const job of [...live]) job.end();
      await flush();
      const all: unknown[] = [];
      for (let index = 0; index < limit; index++) {
        const hold = offers[0]!.reserve();
        assert.ok(hold, `seed ${seed}: place ${index + 1} of ${limit} is lost`);
        all.push(hold);
        assert.ok(hold.readiness().validUntil > Date.now(), `seed ${seed}`);
      }
      assert.equal(offers[0]!.reserve(), undefined);
      for (const offer of offers) await offer.stop();
    }
    t.diagnostic(`${steps} random steps`);
  });
function pendingOffer(slots: GenerationSlots, engine: Engine) {
  const serving = observeControlReadiness(
    engine,
    Date.now() + OFFER_LIFETIME_MS,
    Date.now,
    undefined,
    { perOffer: 1, slots },
  );
  const pending = {
    settings: { engine: { index: 1 } },
    prepared: {
      engine,
      readiness: {
        warmup: { prompt: 'warmup', maxTokens: 1 },
        residencyMs: OFFER_LIFETIME_MS + 1,
        localResources: false,
      },
    },
  } as unknown as PendingSellerOffer;
  const start = () =>
    retrySellerOffers([pending], {
      capacity: { perOffer: 1, slots },
      fetch: globalThis.fetch,
      environment: {},
      snapshot: async () => ({}) as never,
      record: async () => {},
      add: async () => {},
      retryMs: 5,
    });
  return { serving, start };
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

void test('warming a pending offer again takes a place too', async () => {
  let running = 0;
  let most = 0;
  const gate = batchDeferred<void>();
  const { serving, start } = pendingOffer(new GenerationSlots(1), {
    describe: async () => model,
    capabilities: () => capabilities,
    generate: async () => {
      most = Math.max(most, ++running);
      await gate.promise;
      running--;
      return RESULT;
    },
  });
  const answer = serving
    .reserve()!
    .engine.generate({ prompt: 'x', maxTokens: 1 });
  const retry = start();
  await pause(50);
  gate.resolve();
  await answer;
  await retry.stop();
  assert.equal(most, 1);
});

void test('a request takes the place of a pending offer that is warming', async () => {
  const warming = batchDeferred<void>();
  const { serving, start } = pendingOffer(new GenerationSlots(1), {
    describe: async () => model,
    capabilities: () => capabilities,
    generate: ({ prompt, signal }) => {
      if (prompt !== 'warmup') return Promise.resolve(RESULT);
      warming.resolve();
      return new Promise((_resolve, reject) => {
        signal!.addEventListener('abort', () => reject(new Error('cut')));
      });
    },
  });
  const retry = start();
  await warming.promise;
  assert.equal(serving.readiness().busy, false);
  const hold = serving.reserve();
  assert.ok(hold);
  assert.equal(
    await hold.engine.generate({ prompt: 'x', maxTokens: 1 }),
    RESULT,
  );
  await retry.stop();
  assert.deepEqual(retry.pending(), [1]);
});
