import assert from 'node:assert/strict';
import test from 'node:test';

import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { blockProduct } from './support/batch-block-product';

type Stage = typeof BATCH_METHODS.PREPARE | typeof BATCH_METHODS.EXECUTE;

async function refusedAt(stage: Stage, blocks: boolean) {
  const f = await blockProduct({ blocks });
  await f.buyer.execute(await f.offers.quote(1), f.offers.input);
  const before = f.f.seller().snapshot();
  const generations = f.offers.generations();
  const quote = await f.offers.quote(2);
  const exchange = f.service.exchange;
  const reached: string[] = [];
  f.service.exchange = (request, ...rest) => {
    if (request.method === stage) {
      reached.push(request.method);
      f.offers.busy(true);
    }
    return exchange(request, ...rest);
  };
  const failure: unknown = await f.buyer.execute(quote, f.offers.input).then(
    () => undefined,
    (error: unknown) => error,
  );
  await f.buyer.settled();
  await f.wire.settled();
  f.service.exchange = exchange;
  f.offers.busy(false);
  assert.deepEqual(reached, [stage]);
  assert.ok(failure instanceof Error);
  return { f, before, generations, failure };
}

for (const stage of [BATCH_METHODS.PREPARE, BATCH_METHODS.EXECUTE] as const)
  for (const blocks of [true, false]) {
    void test(`a seller full at ${stage} refuses with nothing reserved, generated or charged (blocks: ${blocks})`, async (t) => {
      const { f, before, generations, failure } = await refusedAt(
        stage,
        blocks,
      );
      t.after(f.close);
      if (stage === BATCH_METHODS.EXECUTE)
        assert.ok(failure instanceof UnsentSellerBusyError && failure.waitable);
      else
        assert.equal(
          'code' in failure && failure.code,
          PAID_EXECUTION_CODES.BUSY,
        );
      assert.equal(f.offers.generations(), generations);
      assert.deepEqual(f.f.seller().snapshot(), before);
      assert.equal(before.reservedAtomic, '0');
      assert.deepEqual(f.f.calls, ['deposit']);
    });

    void test(`a buyer refused at ${stage} by a full seller can use its channel again (blocks: ${blocks})`, async (t) => {
      const { f } = await refusedAt(stage, blocks);
      t.after(f.close);
      assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
      await f.buyer.execute(await f.offers.quote(3), f.offers.input);
      assert.deepEqual(f.f.calls, ['deposit']);
    });
  }
