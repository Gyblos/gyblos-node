import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';

import {
  BLOCK_TEXT,
  blockProduct,
  blockTestMeter,
  configureBlockEngine,
} from './support/batch-block-product';
import { batchConversation } from './support/batch-conversation';
import { batchDeferred } from './support/batch-deferred';

void test(
  'H64 ready first prefixes share the writer without starving an older continuation',
  { timeout: 20000 },
  async (t) => {
    const f = await blockProduct({ maxInFlight: 5, depositAtomic: '2000' });
    t.after(f.close);
    await f.buyer.execute(await f.offers.quote(1), f.offers.input, t.signal);
    const seller = f.f.seller();
    const { checkpoint } = seller;
    const calls: number[] = [];
    const held = batchDeferred<void>();
    const resume = batchDeferred<void>();
    const advance = batchDeferred<void>();
    const waiting = batchDeferred<void>();
    const firstReady = batchDeferred<void>();
    const engines = Array.from({ length: 5 }, () => ({
      start: batchDeferred<void>(),
      entered: batchDeferred<void>(),
      queued: batchDeferred<void>(),
    }));
    let active = 0;
    f.offers.generate(async (input) => {
      const index = active++;
      const engine = engines[index]!;
      engine.entered.resolve();
      await engine.start.promise;
      const first = input.onText?.('aa ');
      engine.queued.resolve();
      await first;
      if (index === 0) {
        firstReady.resolve();
        await advance.promise;
      }
      const next = input.onText?.('bb cc');
      if (index === 0) waiting.resolve();
      await next;
      return {
        text: BLOCK_TEXT,
        finishReason: ENGINE_DONE_REASONS.STOP,
        usage: {
          inputTokens: 2,
          outputTokens: BLOCK_TEXT.length,
          totalDurationNs: 0,
          loadDurationNs: 0,
          inputDurationNs: 0,
          outputDurationNs: 0,
        },
      };
    });
    t.mock.method(
      seller,
      'checkpoint',
      async (...args: Parameters<typeof checkpoint>) => {
        calls.push(args[0].index);
        if (calls.length === 2) {
          held.resolve();
          await resume.promise;
        }
        return checkpoint(...args);
      },
    );
    const results = Promise.all(
      engines.map(async (_, i) =>
        f.buyer.execute(await f.offers.quote(i + 2), f.offers.input, t.signal),
      ),
    );
    try {
      await Promise.race([
        Promise.all(engines.map((r) => r.entered.promise)),
        results,
      ]);
      engines[0]!.start.resolve();
      await Promise.race([firstReady.promise, results]);
      engines[1]!.start.resolve();
      await Promise.race([held.promise, results]);
      advance.resolve();
      await Promise.race([waiting.promise, results]);
      for (const row of engines.slice(2)) {
        row.start.resolve();
        await Promise.race([row.queued.promise, results]);
      }
      await delay(0);
      assert.deepEqual(calls, [0, 0]);
    } finally {
      for (const row of engines) row.start.resolve();
      advance.resolve();
      resume.resolve();
      await results;
    }
    assert.deepEqual(calls.slice(0, 6), [0, 0, 0, 0, 1, 0]);
    assert.equal((await f.buyer.close()).chargedAtomic, '480');
  },
);

void test(
  'H64 adjacent admissions can reach the seller together but a checkpoint must wait for both',
  { timeout: 20000 },
  async (t) => {
    const f = await blockProduct({ maxInFlight: 2 });
    t.after(f.close);
    await f.buyer.execute(await f.offers.quote(1), f.offers.input, t.signal);
    const seller = f.f.seller();
    const { reserveBlocks } = seller;
    const checkpoint = t.mock.method(seller, 'checkpoint');
    const first = batchDeferred<void>();
    const second = batchDeferred<void>();
    const resume = batchDeferred<void>();
    let arrived = 0;
    t.mock.method(
      seller,
      'reserveBlocks',
      async (...args: Parameters<typeof reserveBlocks>) => {
        const index = ++arrived;
        const grant = await reserveBlocks(...args);
        if (index === 1) {
          first.resolve();
          await resume.promise;
        } else second.resolve();
        return grant;
      },
    );
    const a = f.buyer.execute(
      await f.offers.quote(2),
      f.offers.input,
      t.signal,
    );
    await Promise.race([first.promise, a]);
    const b = f.buyer.execute(
      await f.offers.quote(3),
      f.offers.input,
      t.signal,
    );
    const results = Promise.allSettled([a, b]);
    try {
      const observed = await Promise.race([
        second.promise.then(() => true),
        delay(3000, false, { ref: false }),
      ]);
      assert.ok(observed, 'second reservation waited for the first caller');
      assert.equal(checkpoint.mock.callCount(), 0);
    } finally {
      resume.resolve();
      await results;
    }
    for (const answer of await results)
      assert.equal(answer.status, 'fulfilled');
    assert.equal((await f.buyer.close()).chargedAtomic, '240');
  },
);

void test(
  'warm block channel lets B complete while A pauses at a signed prefix',
  { timeout: 15000 },
  async (t) => {
    const f = await blockProduct({ maxInFlight: 2 });
    t.after(f.close);
    await f.buyer.execute(await f.offers.quote(1), f.offers.input);
    const paused = batchDeferred<void>();
    const resume = batchDeferred<void>();
    const first = f.buyer.execute(
      await f.offers.quote(2),
      f.offers.input,
      undefined,
      async () => {
        paused.resolve();
        await resume.promise;
      },
    );
    try {
      await Promise.race([paused.promise, first]);
      const second = await f.buyer.execute(
        await f.offers.quote(3),
        f.offers.input,
      );
      assert.equal(second.text, BLOCK_TEXT);
      assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '192');
    } finally {
      resume.resolve();
      await first;
    }
    assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '240');
    assert.equal(f.offers.generations(), 3);
    assert.equal(f.wire.connections(), 1);
    assert.deepEqual(f.f.calls, ['deposit']);
    assert.equal((await f.buyer.close()).chargedAtomic, '240');
  },
);

for (const cancel of [true, false])
  void test(
    'a signed prefix survives ' +
      (cancel ? 'client cancellation' : 'engine failure') +
      ' without blocking the next request',
    { timeout: 20000 },
    async (t) => {
      const f = await blockProduct({ maxInFlight: 2, settleInterrupted: true });
      t.after(f.close);
      await f.buyer.execute(await f.offers.quote(1), f.offers.input);
      const controller = new AbortController();
      if (!cancel)
        f.offers.generate(async (input) => {
          await input.onText?.('aa ');
          throw new Error('Synthetic engine interruption');
        });
      const quote = await f.offers.quote(2);
      await assert.rejects(
        f.buyer.execute(quote, f.offers.input, controller.signal, async () => {
          if (cancel) controller.abort();
        }),
      );
      await f.buyer.settled();
      await f.wire.settled();
      for (const participant of [f.f.buyer, f.f.seller()]) {
        assert.equal(participant.snapshot().cumulativeAtomic, '112');
        assert.equal(participant.snapshot().reservedAtomic, '0');
      }
      configureBlockEngine(f.offers);
      await f.buyer.execute(await f.offers.quote(3), f.offers.input);
      assert.equal(f.offers.generations(), 3);
      assert.equal(f.wire.connections(), 1);
      assert.deepEqual(f.f.calls, ['deposit']);
      assert.equal((await f.buyer.close()).chargedAtomic, '192');
    },
  );

void test('shared buyer manager attributes only its own amount when another quote finishes first', async (t) => {
  const f = await batchConversation(blockTestMeter, undefined, false, 2);
  t.after(f.close);
  const manager = f.buyer();
  const signal = AbortSignal.timeout(15000);
  const warm = await manager.execute(await f.quote(1), f.offers.input, signal);
  const paused = batchDeferred<void>();
  const resume = batchDeferred<void>();
  const first = manager.execute(
    await f.quote(2),
    f.offers.input,
    signal,
    async () => {
      paused.resolve();
      await resume.promise;
    },
  );
  try {
    await Promise.race([paused.promise, first]);
    const second = await manager.execute(
      await f.quote(3),
      f.offers.input,
      signal,
    );
    assert.equal(second.approval.approvedAtomic, warm.approval.approvedAtomic);
  } finally {
    resume.resolve();
    await first;
  }
  assert.equal(
    (await first).approval.approvedAtomic,
    warm.approval.approvedAtomic,
  );
  assert.equal(f.wire.connections(), 1);
});
