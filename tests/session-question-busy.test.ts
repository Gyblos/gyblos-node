import assert from 'node:assert/strict';
import { test } from 'node:test';

import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { blockProduct } from './support/batch-block-product';

type Method = (typeof BATCH_METHODS)[keyof typeof BATCH_METHODS];
type Code = ConstructorParameters<typeof BatchChannelError>[0];

async function refusing(blocks: boolean) {
  const f = await blockProduct({ blocks });
  const exchange = f.service.exchange;
  const refusals = new Map<Method, { times: number; code: Code }>();
  f.service.exchange = async (...args) => {
    const { method } = args[0];
    const refusal = refusals.get(method);
    if (refusal && refusal.times > 0) {
      refusal.times--;
      throw new BatchChannelError(refusal.code);
    }
    return exchange(...args);
  };
  return {
    f,
    refuse: (method: Method, times: number, code: Code = SESSION_CODES.BUSY) =>
      refusals.set(method, { times, code }),
    ask: async (index: number) =>
      f.buyer.execute(await f.offers.quote(index), f.offers.input),
  };
}
const waits = (error: unknown) =>
  error instanceof UnsentSellerBusyError && error.waitable;

for (const blocks of [true, false]) {
  void test(`a question refused again and again because the seller serves other buyers keeps its channel (blocks: ${blocks})`, async (t) => {
    const { f, refuse, ask } = await refusing(blocks);
    t.after(f.close);
    await ask(1);
    const { channelId } = f.f.buyer.snapshot();
    refuse(BATCH_METHODS.EXECUTE, 3, PAID_EXECUTION_CODES.BUSY);
    for (const index of [2, 3, 4]) {
      await assert.rejects(ask(index), waits);
      assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
    }
    await ask(5);
    assert.equal(f.f.buyer.snapshot().channelId, channelId);
    assert.deepEqual(f.f.calls, ['deposit']);
  });

  void test(`a question that a full seller declines waits for its turn on the same channel (blocks: ${blocks})`, async (t) => {
    const { f, refuse, ask } = await refusing(blocks);
    t.after(f.close);
    await ask(1);
    const { channelId } = f.f.buyer.snapshot();
    refuse(BATCH_METHODS.EXECUTE, 3, SESSION_CODES.REQUEST_DECLINED);
    for (const index of [2, 3, 4]) {
      await assert.rejects(ask(index), waits);
      assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
    }
    assert.equal(f.offers.generations(), 1);
    await ask(5);
    assert.equal(f.f.buyer.snapshot().channelId, channelId);
    assert.deepEqual(f.f.calls, ['deposit']);
  });

  void test(`a refused question is not left in doubt while the seller is still busy with another buyer (blocks: ${blocks})`, async (t) => {
    const { f, refuse, ask } = await refusing(blocks);
    t.after(f.close);
    await ask(1);
    refuse(BATCH_METHODS.EXECUTE, 1);
    refuse(BATCH_METHODS.SNAPSHOT, 2);
    await assert.rejects(ask(2), waits);
    assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
    await ask(3);
    assert.deepEqual(f.f.calls, ['deposit']);
  });
}
