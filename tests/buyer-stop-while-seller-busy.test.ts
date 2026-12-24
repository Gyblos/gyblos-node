import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { BUYER_BUSY_POLICIES } from '@gyblos/core/constants';
import { DeclinedChannelRequest } from '@gyblos/node/batch-buyer';
import { createBuyerRouter } from '@gyblos/node/buyer-routing';
import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { blockProduct } from './support/batch-block-product';
import { batchDeferred } from './support/batch-deferred';

async function questioning(t: TestContext, blocks: boolean) {
  const halt = new AbortController();
  const f = await blockProduct({
    blocks,
    stopping: () => ({ halt: halt.signal, cut: () => undefined }),
  });
  t.after(f.close);
  await f.buyer.execute(await f.offers.quote(1), f.offers.input);
  const asked = batchDeferred<void>();
  const seller = { refusals: 0, questions: 0 };
  const exchange = f.service.exchange;
  f.service.exchange = async (...args) => {
    const { method } = args[0];
    if (method === BATCH_METHODS.EXECUTE && seller.questions++ === 0)
      throw new BatchChannelError(SESSION_CODES.BUSY);
    if (method === BATCH_METHODS.SNAPSHOT) {
      asked.resolve();
      if (seller.refusals-- > 0)
        throw new BatchChannelError(SESSION_CODES.BUSY);
      halt.abort();
    }
    return exchange(...args);
  };
  let index = 1;
  const router = createBuyerRouter({
    now: f.f.now,
    policy: parseBuyerRoutingPolicy({
      onBusy: BUYER_BUSY_POLICIES.WAIT,
      queueWaitMs: 30_000,
      allowPinnedFallback: false,
    }),
    pinnedNodeId: f.f.terms.sellerNodeId,
    priceCeilings: {
      inputAtomicPerMtok: '9000000',
      outputAtomicPerMtok: '9000000',
    },
    unresolved: async () => false,
    reference: async () => f.offers.base.prices,
  });
  const ask = () =>
    router.execute(
      {
        select: async () => {
          const quote = await f.offers.quote(++index);
          return { nodeId: quote.offer.nodeId, quote };
        },
        free: async () => assert.fail('the seller has a price'),
        paid: async ({ quote }, signal, sending) => {
          sending?.();
          const answer = await f.buyer.execute(quote, f.offers.input, signal);
          return answer.text;
        },
      },
      t.signal,
    );
  return { f, halt, asked, seller, ask };
}

for (const blocks of [true, false]) {
  void test(`a question stopped while its seller stays busy is not asked again (blocks: ${blocks})`, async (t) => {
    const { f, halt, asked, seller, ask } = await questioning(t, blocks);
    const { cumulativeAtomic } = f.f.buyer.snapshot();
    seller.refusals = 1;
    const answer = assert.rejects(ask(), DeclinedChannelRequest);
    await asked.promise;
    halt.abort();
    await answer;
    assert.equal(seller.questions, 1);
    assert.equal(f.f.buyer.snapshot().cumulativeAtomic, cumulativeAtomic);
    assert.equal(f.offers.generations(), 1);
  });

  void test(`a question stopped while its seller answers that it took nothing is not asked again (blocks: ${blocks})`, async (t) => {
    const { f, seller, ask } = await questioning(t, blocks);
    const { cumulativeAtomic } = f.f.buyer.snapshot();
    await assert.rejects(ask(), DeclinedChannelRequest);
    assert.equal(seller.questions, 1);
    assert.equal(f.f.buyer.snapshot().cumulativeAtomic, cumulativeAtomic);
    assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
    assert.equal(f.offers.generations(), 1);
  });
}
