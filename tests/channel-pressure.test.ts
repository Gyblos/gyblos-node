import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Writable } from 'node:stream';
import { test } from 'node:test';

import { GenerationSlots } from '@gyblos/core/generation-slots';
import { observeControlReadiness } from '@gyblos/node/control-readiness';

import {
  BLOCK_TEXT,
  blockProduct,
  configureBlockEngine,
} from './support/batch-block-product';
import { batchDeferred } from './support/batch-deferred';
import { until } from './support/rpc-route';

void test(
  'C05 saturated consumer retains one checkpoint while a sibling streams and settles',
  { timeout: 20000 },
  async (t) => {
    const f = await blockProduct({ maxInFlight: 2, settleInterrupted: true });
    t.after(f.close);
    const run = async (n: number) =>
      f.buyer.execute(await f.offers.quote(n), f.offers.input, t.signal);
    await run(1);
    const full = batchDeferred<void>();
    const stop = new AbortController();
    let flush = () => {};
    const sink = new Writable({
      highWaterMark: 3,
      write(_chunk, _encoding, callback) {
        flush = callback;
      },
    });
    let deliveries = 0;
    const checkpoints = t.mock.method(f.f.seller(), 'checkpoint');
    const quote = await f.offers.quote(2);
    const a = f.buyer.execute(
      quote,
      f.offers.input,
      stop.signal,
      async (text) => {
        deliveries++;
        assert.equal(sink.write(text), false);
        full.resolve();
        await once(sink, 'drain');
      },
    );
    const cancelled = assert.rejects(a);
    try {
      await Promise.race([full.promise, a]);
      assert.equal(sink.writableLength, 3);
      const peak = process.memoryUsage().heapUsed;
      for (const n of [3, 4, 5]) {
        const b = await run(n);
        assert.equal(b.text, BLOCK_TEXT);
        assert.equal(sink.writableLength, sink.writableHighWaterMark);
        assert.equal(deliveries, 1);
        assert.equal(
          checkpoints.mock.calls.filter(
            (call) =>
              call.arguments[0].bill.requestId === quote.offer.requestId,
          ).length,
          1,
        );
        assert.ok(process.memoryUsage().heapUsed - peak < 64 * 1024 * 1024);
        assert.equal(
          f.f.seller().snapshot().cumulativeAtomic,
          String(112 + (n - 2) * 80),
        );
      }
      assert.ok(process.memoryUsage().heapUsed - peak < 64 * 1024 * 1024);
      t.diagnostic(
        'Heap delta bytes ' + (process.memoryUsage().heapUsed - peak),
      );
      assert.equal(f.wire.connections(), 1);
      stop.abort();
      await cancelled;
    } finally {
      stop.abort();
      flush();
      await cancelled;
      sink.destroy();
    }
    await f.wire.settled();
    for (const side of [f.f.buyer, f.f.seller()]) {
      assert.equal(side.snapshot().reservedAtomic, '0');
      assert.equal(side.snapshot().cumulativeAtomic, '352');
    }
    assert.equal((await f.buyer.close()).chargedAtomic, '352');
  },
);

for (const stage of [
  'before reservation',
  'before START',
  'first block',
  'after END',
]) {
  void test(
    'C06 duplicate cancel ' + stage + ' leaves the sibling running',
    { timeout: 20000 },
    async (t) => {
      const f = await blockProduct({ maxInFlight: 2, settleInterrupted: true });
      t.after(f.close);
      await f.buyer.execute(await f.offers.quote(1), f.offers.input);
      const started = batchDeferred<void>();
      const release = batchDeferred<void>();
      const sibling = f.buyer.execute(
        await f.offers.quote(2),
        f.offers.input,
        t.signal,
        async () => {
          started.resolve();
          await release.promise;
        },
      );
      const seller = f.f.seller();
      const c = await f.offers.quote(3);
      const target = {
        requestId: c.offer.requestId,
        channelId: seller.snapshot().channelId,
      };
      const controller = new AbortController();
      function cancel() {
        for (let i = 0; i < 2; i++)
          f.service.stop?.(target, f.f.terms.buyerNodeId);
      }
      try {
        await Promise.race([started.promise, sibling]);
        if (stage === 'before reservation') {
          cancel();
          controller.abort();
        }
        if (stage === 'before START') {
          const reserve = seller.reserveBlocks.bind(seller);
          t.mock.method(
            seller,
            'reserveBlocks',
            async (
              ...args: Parameters<typeof reserve>
            ): ReturnType<typeof reserve> => {
              const grant = await reserve(...args);
              if (args[0].requestId === target.requestId) cancel();
              return grant;
            },
          );
        }
        const request = f.buyer.execute(
          c,
          f.offers.input,
          controller.signal,
          async () => {
            if (stage === 'first block') {
              cancel();
              controller.abort();
            }
          },
        );
        if (stage === 'after END') {
          await request;
          cancel();
        } else await assert.rejects(request);
        const expected =
          stage === 'after END' ? 80 : stage === 'first block' ? 32 : 0;
        await until(() => seller.snapshot().reservedAtomic === '168');
        for (const side of [seller, f.f.buyer]) {
          assert.equal(side.snapshot().reservedAtomic, '168');
          assert.equal(
            side.snapshot().cumulativeAtomic,
            String(112 + expected),
          );
        }
        assert.equal(f.offers.generations(), expected ? 3 : 2);
      } finally {
        release.resolve();
        await sibling;
      }
      const charged =
        stage === 'after END' ? 240 : stage === 'first block' ? 192 : 160;
      for (const side of [seller, f.f.buyer]) {
        assert.equal(side.snapshot().reservedAtomic, '0');
        assert.equal(side.snapshot().cumulativeAtomic, String(charged));
      }
      const closed = await f.buyer.close();
      assert.equal(closed.chargedAtomic, String(charged));
      assert.equal(closed.refundedAtomic, String(1000 - charged));
    },
  );
}

for (const partial of [false, true]) {
  void test(
    'C07 failed generation releases only unsigned usage, partial=' +
      String(partial),
    { timeout: 20000 },
    async (t) => {
      const f = await blockProduct({ maxInFlight: 2, settleInterrupted: true });
      t.after(f.close);
      const run = async (n: number) =>
        f.buyer.execute(await f.offers.quote(n), f.offers.input, t.signal);
      await run(1);
      f.offers.generate(async (input) => {
        if (partial) await input.onText?.('aa ');
        throw new Error('Synthetic interruption');
      });
      await assert.rejects(run(2));
      await f.buyer.settled();
      await f.wire.settled();
      for (const side of [f.f.buyer, f.f.seller()]) {
        assert.equal(side.snapshot().reservedAtomic, '0');
        assert.equal(side.snapshot().cumulativeAtomic, partial ? '112' : '80');
      }
      configureBlockEngine(f.offers);
      assert.equal((await run(3)).text, BLOCK_TEXT);
      assert.equal(
        (await f.buyer.close()).chargedAtomic,
        partial ? '192' : '160',
      );
    },
  );
}

void test(
  'C07 orphan keeps its slot until the engine exits while healthy capacity stays available',
  { timeout: 20000 },
  async (t) => {
    const f = await blockProduct({ maxInFlight: 2, settleInterrupted: true });
    t.after(f.close);
    const slots = new GenerationSlots(2);
    const live = observeControlReadiness(
      f.offers.live.engine,
      f.f.now() + 60000,
      f.f.now,
      undefined,
      { perOffer: 2, slots },
    );
    f.offers.live.reserve = live.reserve;
    const run = async (n: number) =>
      f.buyer.execute(await f.offers.quote(n), f.offers.input, t.signal);
    await run(1);
    const started = batchDeferred<void>();
    const exit = batchDeferred<void>();
    f.offers.generate(async (input) => {
      await input.onText?.('aa ');
      started.resolve();
      await exit.promise;
      throw new Error('Synthetic late failure');
    });
    const quote = await f.offers.quote(2);
    const a = f.buyer.execute(quote, f.offers.input, t.signal);
    try {
      await Promise.race([started.promise, a]);
      configureBlockEngine(f.offers);
      assert.ok(
        f.service.stop?.(
          {
            channelId: f.f.seller().snapshot().channelId,
            requestId: quote.offer.requestId,
          },
          f.f.terms.buyerNodeId,
        ),
      );
      const result = await a;
      assert.equal(result.text, 'aa ');
      assert.equal(result.usage.outputTokens, 3);
      const probe = live.reserve();
      assert.ok(probe);
      assert.equal(live.reserve(), undefined);
      probe.release();
      assert.equal((await run(3)).text, BLOCK_TEXT);
    } finally {
      exit.resolve();
    }
    await until(() => {
      const first = live.reserve();
      const second = live.reserve();
      first?.release();
      second?.release();
      return !!second;
    });
    for (const side of [f.f.buyer, f.f.seller()]) {
      assert.equal(side.snapshot().reservedAtomic, '0');
      assert.equal(side.snapshot().cumulativeAtomic, '200');
    }
    assert.equal((await f.buyer.close()).chargedAtomic, '200');
  },
);

for (const scenario of ['stop', 'busy', 'excess'] as const)
  void test(
    scenario === 'stop'
      ? 'C06 an inconsistent refusal snapshot cannot free an unsigned hold beside a live sibling'
      : 'C06 a busy refusal preserves both holds for an inconsistent ' +
          scenario +
          ' reservation',
    { timeout: 20000 },
    async (t) => {
      const f = await blockProduct({ maxInFlight: 2, settleInterrupted: true });
      t.after(f.close);
      await f.buyer.execute(await f.offers.quote(1), f.offers.input);
      const ready = batchDeferred<void>();
      const release = batchDeferred<void>();
      const sibling = f.buyer.execute(
        await f.offers.quote(2),
        f.offers.input,
        t.signal,
        async () => {
          ready.resolve();
          await release.promise;
        },
      );
      try {
        await Promise.race([ready.promise, sibling]);
        const seller = f.f.seller();
        const snapshot = seller.snapshot.bind(seller);
        const quote = await f.offers.quote(3);
        const reserve = seller.reserveBlocks.bind(seller);
        if (scenario !== 'stop') {
          const begin = f.f.buyer.beginBlocks.bind(f.f.buyer);
          t.mock.method(
            f.f.buyer,
            'beginBlocks',
            async (...args: Parameters<typeof begin>) => {
              const grant = await begin(...args);
              f.offers.busy(true);
              return grant;
            },
          );
        } else
          t.mock.method(
            seller,
            'reserveBlocks',
            async (
              ...args: Parameters<typeof reserve>
            ): ReturnType<typeof reserve> => {
              const grant = await reserve(...args);
              assert.ok(
                f.service.stop?.(
                  {
                    channelId: snapshot().channelId,
                    requestId: quote.offer.requestId,
                  },
                  f.f.terms.buyerNodeId,
                ),
              );
              return grant;
            },
          );
        const incomplete = t.mock.method(seller, 'snapshot', () => ({
          ...snapshot(),
          reservedAtomic: scenario === 'excess' ? '169' : '0',
        }));
        await assert.rejects(f.buyer.execute(quote, f.offers.input, t.signal));
        assert.ok(incomplete.mock.callCount() > 0);
        incomplete.mock.restore();
        assert.equal(snapshot().reservedAtomic, '168');
        assert.equal(f.f.buyer.snapshot().reservedAtomic, '368');
      } finally {
        f.offers.busy(false);
        release.resolve();
        await sibling;
      }
      assert.equal(f.f.buyer.snapshot().reservedAtomic, '200');
      assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '160');
    },
  );
