import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createSellerStops } from '@gyblos/node/stopped-generation';
import {
  createBatchBuyer,
  createBatchSeller,
} from '@gyblos/payments-upto/batch-session';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  buildBatchExecutionRequest,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { ENGINE_KINDS } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { blockProduct } from './support/batch-block-product';
import { batchDeferred } from './support/batch-deferred';
import { sessionRig } from './support/batch-session';

void test('F03 repeating a live hold returns identical terms and only one start grant per peer', async (t) => {
  const f = await sessionRig({ maxInFlight: 2 });
  t.after(f.dispose);
  await f.open();
  const request = f.request(1);
  const peer = f.terms.buyerNodeId;
  const digest = '55'.repeat(32);
  const seller = f.seller();
  for (const repeat of [
    () => f.buyer.beginBlocks(request, digest),
    () => seller.reserveBlocks(request, peer),
  ]) {
    const results = await Promise.all([repeat(), repeat(), repeat()]);
    assert.deepEqual(
      results.map((r) => r.fresh),
      [true, false, false],
    );
    for (const grant of results) assert.deepEqual(grant.request, request);
  }
  assert.equal(f.buyer.snapshot().reservedAtomic, request.maxAtomic);
  assert.deepEqual(f.buyer.snapshot(), seller.snapshot());
  await assert.rejects(f.buyer.beginBlocks(request, '56'.repeat(32)), {
    code: SESSION_CODES.BINDING,
  });
  await assert.rejects(f.buyer.beginBlocks(request), {
    code: SESSION_CODES.BINDING,
  });
  await assert.rejects(seller.reserveBlocks(request, '00'.repeat(32)), {
    code: SESSION_CODES.BINDING,
  });
  await f.dispose();
  const buyer = await createBatchBuyer(f.buyerOptions);
  const restored = await createBatchSeller(f.sellerOptions);
  t.after(async () => {
    await buyer.dispose();
    await restored.dispose();
  });
  await assert.rejects(buyer.beginBlocks(request, digest), {
    code: SESSION_CODES.BUSY,
  });
  await assert.rejects(restored.reserveBlocks(request, peer), {
    code: SESSION_CODES.BUSY,
  });
});
void test(
  'F03 outstanding START observers share one generation and one receipt per peer',
  { timeout: 20000 },
  async (t) => {
    let buyerReceipts = 0;
    let sellerReceipts = 0;
    const f = await blockProduct({
      maxInFlight: 2,
      receipts: () => ({
        engineKind: ENGINE_KINDS.OLLAMA,
        publisher: {
          publish: () => {
            sellerReceipts++;
          },
        },
      }),
      receipt: () => {
        buyerReceipts++;
      },
    });
    t.after(f.close);
    const quote = await f.offers.quote(1);
    const input = f.offers.input;
    const full = batchDeferred<void>();
    const release = batchDeferred<void>();
    const onDelta = async () => {
      full.resolve();
      await release.promise;
    };
    const first = f.buyer.execute(quote, input, t.signal, onDelta);
    try {
      await Promise.race([full.promise, first]);
      const observer = new AbortController();
      const cancel = f.buyer.execute(quote, input, observer.signal);
      observer.abort();
      await assert.rejects(cancel);
      await assert.rejects(
        f.buyer.execute(
          quote,
          { ...input, maxTokens: input.maxTokens - 1 },
          t.signal,
        ),
        { code: SESSION_CODES.BINDING },
      );
      await assert.rejects(
        f.buyer.execute(
          { ...quote, offer: { ...quote.offer, maxAtomic: '900' } },
          input,
          t.signal,
        ),
      );
      const retry = f.buyer.execute(
        structuredClone(quote),
        structuredClone(input),
        t.signal,
      );
      const sameStream = f.buyer.execute(quote, input, t.signal, onDelta);
      release.resolve();
      const [answer, duplicate, streamResult] = await Promise.all([
        first,
        retry,
        sameStream,
      ]);
      assert.deepEqual(duplicate, answer);
      assert.deepEqual(streamResult, answer);
    } finally {
      release.resolve();
      await first;
    }
    await assert.rejects(f.buyer.execute(quote, input, t.signal));
    assert.equal(f.offers.generations(), 1);
    assert.equal(buyerReceipts, 1);
    assert.equal(sellerReceipts, 1);
    assert.equal((await f.buyer.close()).chargedAtomic, '80');
  },
);

void test('F03 a second seller EXECUTE cannot replace the original stop handle', async (t) => {
  const f = await blockProduct({ maxInFlight: 2 });
  t.after(f.close);
  const quote = await f.offers.quote(1);
  const peer = f.f.terms.buyerNodeId;
  await f.f.open();
  const request: BatchChannelRequest = {
    version: BATCH_CHANNEL.version,
    requestId: quote.offer.requestId,
    method: BATCH_METHODS.EXECUTE,
    params: buildBatchExecutionRequest(
      f.f.buyer.snapshot().channelId,
      quote,
      f.offers.input,
    ),
  };
  const stops = createSellerStops();
  const done = batchDeferred<void>();
  let calls = 0;
  const first = stops.run(request, peer, async (halt) => {
    calls++;
    await done.promise;
    return halt?.aborted;
  });
  try {
    await assert.rejects(
      stops.run(request, peer, async () => {
        calls++;
      }),
      { code: SESSION_CODES.BUSY },
    );
    assert.equal(stops.stop(request.params, peer), true);
    assert.equal(calls, 1);
  } finally {
    done.resolve();
  }
  assert.equal(await first, true);
  assert.equal(stops.stop(request.params, peer), false);
});
