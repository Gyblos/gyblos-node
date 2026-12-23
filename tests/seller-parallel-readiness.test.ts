import assert from 'node:assert/strict';
import test from 'node:test';

import { createControlQuote } from '@gyblos/core/control-quotes';
import { GenerationSlots } from '@gyblos/core/generation-slots';
import { observeControlReadiness } from '@gyblos/node/control-readiness';
import {
  ENGINE_DONE_REASONS,
  ENGINE_ERROR_CODES,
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

function parallelSeller(start = 10_000, places = 5, timeoutMs = 1000) {
  let now = start;
  let checks = 0;
  let outcome: ReturnType<typeof batchDeferred<Error | void>> | undefined;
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
      timeoutMs,
      check: async () => {
        checks++;
        const failure = await outcome?.promise;
        if (failure) throw failure;
        return { model, offerExpiresAt: now + 100 };
      },
    },
    { perOffer: places, slots: new GenerationSlots(places) },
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
    holdCheck: () => {
      outcome = batchDeferred<Error | void>();
      return outcome;
    },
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

void test('a running check leaves every place of the seller open while the previous check is valid', async (t) => {
  const seller = parallelSeller(10_000, 2);
  t.after(() => seller.observed.stop());
  const check = seller.holdCheck();
  seller.setNow(10_090);
  const checking = seller.observed.tick();
  assert.equal(seller.ready(), true);
  const first = seller.observed.reserve();
  assert.ok(first);
  assert.equal(seller.observed.readiness().busy, false);
  const second = seller.observed.reserve();
  assert.ok(second);
  assert.equal(seller.observed.readiness().busy, true);
  assert.equal(seller.ready(), true);
  assert.equal(await checking, false);
  first.release();
  second.release();
  check.resolve();
});

void test('with one place a request takes the place of a running check and starts once the check has ended', async (t) => {
  const seller = parallelSeller(10_000, 1);
  t.after(() => seller.observed.stop());
  const check = seller.holdCheck();
  seller.setNow(10_090);
  const checking = seller.observed.tick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(seller.observed.readiness().busy, false);
  const hold = seller.observed.reserve();
  assert.ok(hold);
  assert.equal(await checking, false);
  assert.equal(seller.observed.reserve(), undefined);
  assert.equal(hold.readiness().validUntil, 10_100);
  const answer = hold.engine.generate({ prompt: 'synthetic', maxTokens: 1 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(seller.generations(), 0);
  check.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(seller.generations(), 1);
  seller.finish(0);
  await answer;
  assert.ok(seller.observed.reserve());
});

void test('a request given up before the check it replaced has ended leaves the place taken until then', async (t) => {
  const seller = parallelSeller(10_000, 1);
  t.after(() => seller.observed.stop());
  const check = seller.holdCheck();
  seller.setNow(10_090);
  void seller.observed.tick();
  await new Promise((resolve) => setImmediate(resolve));
  const hold = seller.observed.reserve();
  assert.ok(hold);
  const cut = new AbortController();
  const answer = hold.engine.generate({
    prompt: 'synthetic',
    maxTokens: 1,
    signal: cut.signal,
  });
  const reason = new Error('Synthetic cancellation');
  cut.abort(reason);
  await assert.rejects(answer, reason);
  hold.release();
  assert.equal(seller.generations(), 0);
  assert.equal(seller.observed.readiness().busy, true);
  assert.equal(seller.observed.reserve(), undefined);
  check.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(seller.observed.reserve());
});

void test('once the previous check has expired a running check keeps its place', async (t) => {
  const seller = parallelSeller(10_000, 1);
  t.after(() => seller.observed.stop());
  const check = seller.holdCheck();
  seller.setNow(10_100);
  const checking = seller.observed.tick();
  assert.equal(seller.observed.readiness().busy, true);
  assert.equal(seller.observed.reserve(), undefined);
  check.resolve();
  assert.equal(await checking, true);
  assert.ok(seller.observed.reserve());
});

void test('a check that fails refuses a request that already had its place', async (t) => {
  const seller = parallelSeller(10_000, 2);
  t.after(() => seller.observed.stop());
  const check = seller.holdCheck();
  seller.setNow(10_090);
  const checking = seller.observed.tick();
  const hold = seller.observed.reserve();
  assert.ok(hold);
  check.resolve(new Error('Synthetic engine failure'));
  assert.equal(await checking, false);
  assert.equal(seller.ready(), false);
  await assert.rejects(
    hold.engine.generate({ prompt: 'synthetic', maxTokens: 1 }),
    { code: ENGINE_ERROR_CODES.UNAVAILABLE },
  );
  assert.equal(seller.generations(), 0);
});

void test('a check that hangs past its deadline leaves the only place expired, not busy, until the engine ends it', async (t) => {
  const seller = parallelSeller(10_000, 1, 10);
  t.after(() => seller.observed.stop());
  const check = seller.holdCheck();
  seller.setNow(10_090);
  assert.equal(await seller.observed.tick(), false);
  assert.equal(seller.observed.readiness().busy, false);
  assert.equal(seller.ready(), false);
  assert.equal(seller.observed.reserve(), undefined);
  check.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await seller.observed.tick(), true);
  assert.equal(seller.ready(), true);
});
