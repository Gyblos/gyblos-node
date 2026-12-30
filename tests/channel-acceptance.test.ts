import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBatchBuyer } from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

void test('F01 competing block holds respect an exact one-million-unit budget on both peers', async (t) => {
  const rig = await sessionRig({ depositAtomic: '1000000', maxInFlight: 3 });
  await rig.buyer.dispose();
  const seller = rig.seller();
  t.after(() => seller.dispose());
  const { terms, request, buyerOptions } = rig;
  const { payer } = buyerOptions;
  let signatures = 0;
  const buyer = await createBatchBuyer({
    ...buyerOptions,
    payer: {
      ...payer,
      signMessages: async (...args: Parameters<typeof payer.signMessages>) => {
        signatures++;
        return payer.signMessages(...args);
      },
    },
  });
  t.after(() => buyer.dispose());
  await seller.open(await buyer.open(undefined, true));
  const afterOpen = signatures;
  const peer = terms.buyerNodeId;
  for (const side of [buyer, seller]) {
    const reserve = (row: ReturnType<typeof request>) =>
      side === buyer ? buyer.beginBlocks(row) : seller.reserveBlocks(row, peer);
    await Promise.all([
      reserve(request(1, '600000')),
      assert.rejects(reserve(request(2, '600000')), {
        code: SESSION_CODES.LIMIT,
      }),
    ]);
    assert.equal(side.snapshot().reservedAtomic, '600000');
    await assert.rejects(reserve(request(3, '400001')), {
      code: SESSION_CODES.LIMIT,
    });
    await reserve(request(4, '400000'));
    await assert.rejects(reserve(request(5, '1')), {
      code: SESSION_CODES.LIMIT,
    });
    assert.equal(side.snapshot().reservedAtomic, '1000000');
    assert.equal(side.snapshot().cumulativeAtomic, '0');
  }
  assert.deepEqual(buyer.snapshot(), seller.snapshot());
  assert.equal(await buyer.recoverBlockApproval(), undefined);
  assert.equal(signatures, afterOpen);
  assert.deepEqual(rig.calls, ['deposit']);
});
