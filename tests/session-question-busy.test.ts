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

const BUSY_MS = 4_000;
const MOST_READS = 5;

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

  void test(`a second refusal on a free channel is still busy, not in doubt, when the seller cannot close it now (blocks: ${blocks})`, async (t) => {
    const { f, refuse, ask } = await refusing(blocks);
    t.after(f.close);
    await ask(1);
    refuse(BATCH_METHODS.EXECUTE, 2);
    refuse(BATCH_METHODS.CLOSE, 1);
    for (const index of [2, 3]) {
      await assert.rejects(ask(index), waits);
      assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
    }
  });
}

void test('the state of a refused question is asked for less often the longer the seller stays busy', async (t) => {
  const { f, refuse, ask } = await refusing(false);
  t.after(f.close);
  await ask(1);
  refuse(BATCH_METHODS.EXECUTE, 1);
  const { exchange } = f.service;
  let asked = 0;
  let first: number | undefined;
  f.service.exchange = async (...args) => {
    if (args[0].method === BATCH_METHODS.SNAPSHOT) {
      asked++;
      first ??= performance.now();
      if (performance.now() - first < BUSY_MS)
        throw new BatchChannelError(SESSION_CODES.BUSY);
    }
    return exchange(...args);
  };
  await assert.rejects(ask(2), waits);
  assert.ok(asked <= MOST_READS, `asked ${asked} times`);
  assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
});
