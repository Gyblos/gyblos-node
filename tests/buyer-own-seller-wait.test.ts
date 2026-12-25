import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import {
  executeBuyerFree,
  FreeSelectionFailure,
  type FreeBuyerDependencies,
} from '@gyblos/buyer/free-execution';
import { freeAdmission } from '@gyblos/buyer/free-parallel';
import type { RoutedModel } from '@gyblos/buyer/model-routes';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import {
  createBuyerRouter,
  type BuyerRoutePorts,
} from '@gyblos/node/buyer-routing';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';

import { freeSellerFixture } from './support/free-seller';
import { multisellerSession } from './support/multiseller-session';

const ANSWER_MS = 180_000;
const LONG_MS = ANSWER_MS * 2;
const BEAT_MS = 30_000;

class NoSeller extends Error {}

function clock(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const settle = async () => {
    for (let turn = 0; turn < 30; turn++)
      await new Promise((resolve) => setImmediate(resolve));
  };
  return {
    settle,
    async pass(ms: number, beat = () => {}) {
      for (let left = ms; left > 0; left -= BEAT_MS) {
        t.mock.timers.tick(Math.min(left, BEAT_MS));
        beat();
        await settle();
      }
    },
  };
}
function until(signal: AbortSignal, finish: (done: () => void) => void) {
  return new Promise<void>((resolve, reject) => {
    finish(resolve);
    signal.addEventListener('abort', () => reject(signal.reason));
  });
}
function holds() {
  let waiting = 0;
  let count = 0;
  const ended: string[] = [];
  return {
    hold: () => {
      waiting++;
      count++;
      return () => {
        waiting--;
        setTimeout(() => ended.push('request'), ANSWER_MS);
      };
    },
    ended,
    watch: (signal: AbortSignal) =>
      signal.addEventListener('abort', () => ended.push('answer')),
    waiting: () => waiting,
    count: () => count,
  };
}

for (const says of ['its price', 'that it is busy'])
  void test(`a paid question waits for another one of the same buyer longer than an answer can take when the seller says ${says}`, async (t) => {
    const saysBusy = says !== 'its price';
    let serving = false;
    let polls = 0;
    const source = await multisellerSession();
    const quote = await source.offers[0]!.quote(1);
    const router = createBuyerRouter({
      policy: parseBuyerRoutingPolicy(undefined),
      priceCeilings: {
        inputAtomicPerMtok: '9000000',
        outputAtomicPerMtok: '9000000',
      },
      unresolved: async () => false,
      reference: async () => quote.offer.prices,
      noCandidates: (error) => error instanceof NoSeller,
    });
    t.after(async () => {
      await router.close();
      await source.close();
    });
    const time = clock(t);
    const waits = holds();
    const beats = new Map<string, () => void>();
    const finish = new Map<string, () => void>();
    const ask = (name: string) => {
      const ports = {
        hold: waits.hold,
        busySellers: () => new Set(serving ? [quote.offer.nodeId] : []),
        relist: async () => {
          polls++;
          return false;
        },
        select: async (excluded) => {
          if (excluded.has(quote.offer.nodeId) || (saysBusy && serving))
            throw new NoSeller();
          return { nodeId: quote.offer.nodeId, quote };
        },
        free: async () => assert.fail('priced quotes only'),
        paid: async (_winner, signal, sending, progress) => {
          sending?.();
          serving = true;
          beats.set(name, () => progress?.());
          if (name === 'second') waits.watch(signal);
          await until(signal, (done) => finish.set(name, done));
          return name;
        },
      } satisfies BuyerRoutePorts<string>;
      return router.execute(ports, new AbortController().signal).then(
        ({ result }) => result,
        (error: Error) => error.name,
      );
    };
    const first = ask('first');
    await time.settle();
    const second = ask('second');
    await time.pass(LONG_MS, () => beats.get('first')?.());
    assert.equal(waits.waiting(), 1);
    serving = false;
    finish.get('first')!();
    assert.equal(await first, 'first');
    await time.settle();
    assert.equal(waits.waiting(), 0);
    await time.pass(ANSWER_MS - BEAT_MS);
    assert.deepEqual(waits.ended, []);
    await time.pass(BEAT_MS);
    assert.deepEqual(waits.ended, ['request', 'answer']);
    assert.notEqual(await second, 'second');
    assert.equal(waits.count(), 1);
    assert.equal(polls, 0);
  });

void test('a free question waits for another one of the same buyer longer than an answer can take', async (t) => {
  const { quote } = await (await freeSellerFixture()).request();
  const time = clock(t);
  const waits = holds();
  const admission = freeAdmission(2);
  const finish: Array<() => void> = [];
  const dependencies: FreeBuyerDependencies = {
    enter: () => admission.enter(),
    done: ({ nodeId }) => admission.done(nodeId),
    select: (excluded, signal, needs) =>
      admission.select(
        excluded,
        signal,
        async (skip) => {
          if (skip.has('a'))
            throw new FreeSelectionFailure({
              ok: false,
              code: SELLER_SELECTION_CODES.NO_CANDIDATES,
            });
          return { nodeId: 'a', quote };
        },
        needs?.hold,
      ),
    execute: async (_winner, _request, signal) => {
      if (finish.length) waits.watch(signal);
      await until(signal, (done) => finish.push(done));
      return {
        text: 'ok',
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: ENGINE_DONE_REASONS.STOP,
      };
    },
  };
  const ask = (model?: RoutedModel) =>
    executeBuyerFree(
      { messages: [{ role: 'user', content: 'hi' }], maxTokens: 5 },
      dependencies,
      undefined,
      undefined,
      model,
    ).then(
      ({ text }) => text,
      (error: Error) => error.message,
    );
  const first = ask();
  await time.settle();
  const second = ask({
    selection: { modelId: 'synthetic', variant: null, quantization: null },
    maxTokens: 5,
    dispatch: { paid: false, dispatched: false, hold: waits.hold },
  });
  await time.pass(ANSWER_MS - BEAT_MS);
  assert.equal(waits.waiting(), 1);
  finish[0]!();
  assert.equal(await first, 'ok');
  await time.settle();
  assert.equal(waits.waiting(), 0);
  await time.pass(ANSWER_MS - BEAT_MS);
  assert.deepEqual(waits.ended, []);
  await time.pass(BEAT_MS);
  assert.deepEqual(waits.ended, ['request', 'answer']);
  assert.notEqual(await second, 'ok');
});
