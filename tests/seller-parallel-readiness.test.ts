import assert from 'node:assert/strict';
import test from 'node:test';

import { createControlQuote } from '@gyblos/core/control-quotes';
import { GenerationSlots } from '@gyblos/core/generation-slots';
import { observeControlReadiness } from '@gyblos/node/control-readiness';
import {
  ENGINE_DONE_REASONS,
  FREE_EXECUTION_CODES,
  MODEL_IDENTITIES,
} from '@gyblos/protocol/constants';
import type { Engine, EngineResult } from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { batchDeferred } from './support/batch-deferred';
import { controlFixture } from './support/control-fixture';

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

function parallelSeller(start = 10_000) {
  let now = start;
  let checks = 0;
  const running: (() => void)[] = [];
  const failing: ((error: Error) => void)[] = [];
  const model = { name: 'synthetic', digest: 'synthetic', contextTokens: 2048 };
  const engine: Engine = {
    describe: async () => model,
    capabilities: () => ({
      reportsUsage: true,
      logprobs: false,
      cancellable: true,
      recountable: true,
      modelIdentity: MODEL_IDENTITIES.DIGEST,
    }),
    generate: () =>
      new Promise<EngineResult>((resolve, reject) => {
        running.push(() => resolve(RESULT));
        failing.push(reject);
      }),
  };
  const observed = observeControlReadiness(
    engine,
    now + 100,
    () => now,
    {
      model,
      renewBeforeMs: 20,
      tickMs: 5,
      timeoutMs: 1000,
      check: async () => {
        checks++;
        return { model, offerExpiresAt: now + 100 };
      },
    },
    { perOffer: 5, slots: new GenerationSlots(5) },
  );
  const generate = (signal?: AbortSignal) => {
    const work = observed.engine.generate({
      prompt: 'synthetic',
      maxTokens: 1,
      signal,
    });
    const outcome = work.then(
      () => undefined,
      (error: unknown) => error,
    );
    return outcome;
  };
  return {
    observed,
    generate,
    finish: (index: number) => running[index]!(),
    fail: (index: number) => failing[index]!(new Error('Synthetic 429')),
    generations: () => running.length,
    checks: () => checks,
    now: () => now,
    setNow: (value: number) => {
      now = value;
    },
    ready: () => observed.readiness().validUntil > now,
  };
}

void test('one failed generation does not withdraw an offer that is still answering another buyer', async (t) => {
  const seller = parallelSeller();
  t.after(() => seller.observed.stop());
  const healthy = seller.generate();
  const failed = seller.generate();
  seller.fail(1);
  assert.ok((await failed) instanceof Error);
  assert.equal(seller.ready(), true);
  seller.finish(0);
  assert.equal(await healthy, undefined);
});

for (const [name, reason] of [
  ['cancelled', new Error('Synthetic cancellation')],
  [
    'timed out paid',
    Object.assign(new Error('deadline'), {
      code: PAID_EXECUTION_CODES.TIMEOUT,
    }),
  ],
  [
    'timed out free',
    Object.assign(new Error('deadline'), {
      code: FREE_EXECUTION_CODES.TIMEOUT,
    }),
  ],
] as const)
  void test(`a ${name} request occupies only its own slot while the engine drains it`, async (t) => {
    const seller = parallelSeller();
    t.after(() => seller.observed.stop());
    const healthy = seller.generate();
    const controller = new AbortController();
    const dropped = seller.generate(controller.signal);
    controller.abort(reason);
    assert.equal(seller.ready(), true);
    const next = seller.generate();
    assert.equal(seller.generations(), 3);
    for (const index of [0, 1, 2]) seller.finish(index);
    assert.equal(await healthy, undefined);
    assert.equal(await dropped, reason);
    assert.equal(await next, undefined);
  });

void test('overlapping answers cannot keep the seller from renewing its offer', async (t) => {
  const seller = parallelSeller();
  t.after(() => seller.observed.stop());
  const answers = [seller.generate()];
  for (let index = 1; index <= 10; index++) {
    answers.push(seller.generate());
    seller.finish(index - 1);
    await answers[index - 1];
    seller.setNow(10_000 + index * 20);
    await seller.observed.tick();
  }
  assert.ok(seller.checks() > 0);
  assert.equal(seller.ready(), true);
  seller.finish(10);
  await Promise.all(answers);
});

void test('a neighbour finishing while a quote is signed does not make that quote stale', async (t) => {
  const control = await controlFixture();
  const seller = parallelSeller(control.context.now());
  t.after(() => seller.observed.stop());
  const first = seller.generate();
  const entered = batchDeferred<void>();
  const release = batchDeferred<void>();
  const quote = createControlQuote(
    control.request,
    {
      ...control.context,
      readiness: () => ({ ...seller.observed.readiness(), busy: false }),
    },
    async (bytes) => {
      entered.resolve();
      await release.promise;
      return control.ownerSigner(bytes);
    },
  );
  await entered.promise;
  seller.finish(0);
  await first;
  release.resolve();
  await assert.doesNotReject(quote);
});
