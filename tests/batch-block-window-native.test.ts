import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { ControlAdmission } from '@gyblos/core/control-admission';
import { createBuyerBatchSession } from '@gyblos/node/batch-buyer';
import { sellerLimits } from '@gyblos/node/node-config-limits';
import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import { serveSellerTransport } from '@gyblos/node/seller-transport';
import { inspectBatchSession } from '@gyblos/payments-upto/batch-session';
import { CACHE_USAGE_OPTION } from '@gyblos/protocol/constants';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';

import {
  BLOCK_TEXT,
  blockTestMeter,
  configureBlockEngine,
} from './support/batch-block-product';
import { batchDeferred } from './support/batch-deferred';
import { batchOfferFixture } from './support/batch-iroh-offer';
import { sessionRig } from './support/batch-session';
import { endpoint, within } from './support/native-fixture';
import { NATIVE_TEST_OPTIONS } from './support/native-runtime';
import { until } from './support/rpc-route';

async function warmWindow(t: TestContext, width: number) {
  const seller = await endpoint(undefined, [SESSION_BLOCKS.windowAlpn]);
  const caller = await endpoint(undefined, [SESSION_BLOCKS.windowAlpn]);
  const f = await sessionRig({
    buyerNodeId: caller.id().toString(),
    sellerNodeId: seller.id().toString(),
    maxInFlight: width,
    depositAtomic: '10000',
  });
  const offers = await batchOfferFixture(f.terms, f.owner, f.now);
  configureBlockEngine(offers);
  const quote = (index: number) => offers.quote(index, { blockWindow: width });
  const host = await startSellerSessionHost({
    registry: {
      list: async () => [],
      permits: async (peer) => peer === f.terms.buyerNodeId,
      backend: () => ({
        inspect: () => inspectBatchSession(f.sellerOptions.paths),
        create: async () => f.seller(),
      }),
      async dispose() {},
    },
    description: f.terms,
    owner: f.terms.owner,
    nodeId: f.terms.sellerNodeId,
    maxOperations: width,
    blockWindow: width,
    offers: () => [offers.live],
    now: f.now,
    blockTargetTokens: 2,
  });
  const service = host.service;
  const server = serveSellerTransport(
    seller,
    { free: undefined, batchSessions: service },
    {
      relayOnly: false,
      limits: sellerLimits({ maxConcurrentRequests: width }),
    },
  );
  const buyer = createBuyerBatchSession({
    endpoint: caller,
    destination: seller.addr(),
    terms: f.terms,
    buyer: f.buyer,
    meter: blockTestMeter,
    now: f.now,
    unresolved: async () => false,
    verify: async () => {},
    observe: f.sellerOptions.observe,
    openingQuote: await quote(0),
  });
  t.after(async () => {
    await buyer.disconnect();
    await buyer.settled();
    await caller.close();
    await server.close();
    await host.close();
    await f.dispose();
  });
  assert.equal(service.fundedWindow?.(f.terms.buyerNodeId), undefined);
  await within(buyer.execute(await quote(1), offers.input), 12000);
  assert.equal(
    service.fundedWindow?.(f.terms.buyerNodeId)?.channelId,
    f.seller().snapshot().channelId,
  );
  assert.equal(service.fundedWindow?.(f.terms.sellerNodeId), undefined);
  return { buyer, offers, quote, f, service };
}

void test(
  'native window isolates a cancelled signed prefix from a second request on one connection',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const { buyer, offers, quote, f } = await warmWindow(t, 2);
    const pause = batchDeferred<void>();
    const controller = new AbortController();
    const first = buyer.execute(
      await quote(2),
      offers.input,
      controller.signal,
      async () => {
        pause.resolve();
        await new Promise<void>((resolve) =>
          controller.signal.addEventListener('abort', () => resolve(), {
            once: true,
          }),
        );
      },
    );
    const rejected = assert.rejects(first);
    try {
      await within(Promise.race([pause.promise, first]), 6000);
      const second = await within(
        buyer.execute(await quote(3), offers.input),
        8000,
      );
      assert.equal(second.text, BLOCK_TEXT);
    } finally {
      controller.abort();
      await rejected;
    }
    await buyer.settled();
    assert.equal(f.buyer.snapshot().cumulativeAtomic, '192');
    assert.equal(f.buyer.snapshot().reservedAtomic, '0');
    await until(() => f.seller().snapshot().reservedAtomic === '0');
    assert.deepEqual(f.calls, ['deposit']);
    assert.equal((await within(buyer.close(), 10000)).chargedAtomic, '192');
  },
);

void test(
  'C03 eight native launches use one live seller directory entry and leave management on control',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const { buyer, offers, quote, f, service } = await warmWindow(t, 8);
    const control = t.mock.method(ControlAdmission.prototype, 'openConnection');
    const quotes = await Promise.all(
      Array.from({ length: 8 }, (_, i) => quote(i + 2)),
    );
    const replies = await within(
      Promise.all(quotes.map((q) => buyer.execute(q, offers.input))),
      30000,
    );
    assert.deepEqual(
      replies.map((r) => r.text),
      Array.from({ length: 8 }, () => BLOCK_TEXT),
    );
    assert.equal(control.mock.callCount(), 0);
    assert.equal(offers.generations(), 9);
    for (const side of [f.buyer, f.seller()]) {
      assert.equal(side.snapshot().reservedAtomic, '0');
      assert.equal(side.snapshot().cumulativeAtomic, '720');
    }
    assert.deepEqual(f.calls, ['deposit']);
    assert.equal((await within(buyer.close(), 10000)).chargedAtomic, '720');
    assert.ok(control.mock.callCount() > 0);
    assert.equal(service.fundedWindow?.(f.terms.buyerNodeId), undefined);
  },
);

void test(
  'native window rebases only the signed prefix while other offers use omitted and zero cache rates',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const { buyer, offers, f } = await warmWindow(t, 2);
    const pause = batchDeferred<void>();
    const resume = batchDeferred<void>();
    const counts = [1, 1, 2, 1];
    const engine = offers.live.engine;
    const generate = engine.generate.bind(engine);
    t.mock.method(
      engine,
      'generate',
      async (input: Parameters<typeof generate>[0]) => {
        const hold = counts.length === 4;
        const cached = counts.shift();
        assert.ok(cached !== undefined);
        const result = await generate({
          ...input,
          onText: async (text) => {
            await input.onText?.(text);
            if (hold && text === ' ') {
              pause.resolve();
              await within(resume.promise, 25000);
            }
          },
        });
        input.onCachedInput?.(cached);
        return result;
      },
    );
    const prices = offers.base.prices;
    const discounted = await offers.quote(2, {
      blockWindow: 2,
      options: [CACHE_USAGE_OPTION],
      prices: { ...prices, cachedInputAtomicPerMtok: '1000000' },
    });
    const first = buyer.execute(discounted, offers.input, t.signal);
    try {
      await within(Promise.race([pause.promise, first]), 6000);
      assert.equal(f.buyer.snapshot().cumulativeAtomic, '98');
      const zero = { ...prices, cachedInputAtomicPerMtok: '0' };
      for (const [id, terms, cached, charge, cumulative] of [
        [3, prices, 1, '80', '178'],
        [4, { ...zero, outputAtomicPerMtok: '0' }, 2, '0', '178'],
        [5, zero, 1, '72', '250'],
      ] as const) {
        const quote = await offers.quote(id, {
          blockWindow: 2,
          prices: terms,
          options: [CACHE_USAGE_OPTION],
        });
        const value = await within(
          buyer.execute(quote, offers.input, t.signal),
          8000,
        );
        assert.equal(value.usage.cachedInputTokens, cached);
        const bill = f.buyer.acceptedBill?.(quote.offer.requestId);
        assert.equal(bill?.chargedAtomic, charge);
        assert.equal(bill?.cumulativeAtomic, cumulative);
        assert.equal(f.buyer.snapshot().reservedAtomic, '182');
      }
    } finally {
      resume.resolve();
      await within(first, 8000);
    }
    assert.equal((await first).usage.cachedInputTokens, 1);
    assert.equal(
      f.buyer.acceptedBill?.(discounted.offer.requestId)?.chargedAtomic,
      '73',
    );
    assert.equal(offers.generations(), 5);
    for (const side of [f.buyer, f.seller()]) {
      assert.equal(side.snapshot().reservedAtomic, '0');
      assert.equal(side.snapshot().cumulativeAtomic, '305');
    }
    assert.deepEqual(f.calls, ['deposit']);
    assert.equal((await within(buyer.close(), 10000)).chargedAtomic, '305');
  },
);
