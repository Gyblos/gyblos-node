import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';

import {
  batchPoolPathsIn,
  batchSessionPathsIn,
} from '@gyblos/config/home-payments';
import {
  openBatchBuyerBackend,
  openBatchBuyerPool,
  openBatchSellerBackend,
  recoverBatchPool,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { batchRecoveryRig } from '../support/batch-recovery';

void test('a pool channel the buyer is withdrawing is never renewed or retired', async (t) => {
  const rig = await batchRecoveryRig(t);
  const paths = batchPoolPathsIn({ GYBLOS_HOME: rig.financial.root });
  const options = {
    paths,
    totalDepositAtomic: '4000',
    now: rig.options.now,
    backend: async (child: typeof rig.options.paths) =>
      openBatchBuyerBackend({ ...rig.options, paths: child }),
  };
  let pool = await openBatchBuyerPool(options);
  const second: PaymentSessionTerms = {
    ...rig.financial.terms,
    sellerNodeId: '56'.repeat(32),
  };
  await pool.allocate(second);
  const buyer = await (await pool.backend(second.sellerNodeId)).create(second);
  const payload = await buyer.open();
  const seller = await openBatchSellerBackend({
    ...rig.options,
    paths: batchSessionPathsIn(
      { GYBLOS_HOME: join(rig.financial.root, 'second') },
      'seller',
    ),
    feePayer: rig.financial.vm.feePayer,
    authorizer: rig.financial.vm.authorizer,
    signer: rig.financial.vm.signer,
  }).create(second, payload);
  await seller.open(payload);
  await buyer.dispose();
  await seller.dispose();
  await pool.dispose();
  await recoverBatchPool({ ...rig.options, paths });
  pool = await openBatchBuyerPool(options);
  t.after(pool.dispose);
  const row = (await pool.list()).find(
    (entry) => entry.terms.sellerNodeId === second.sellerNodeId,
  );
  assert.equal(row?.stored?.snapshot.state, SESSION_STATES.CLOSING);
  const before = await pool.list();
  const sends = rig.financial.vm.sends();
  for (const retire of [true, false])
    await assert.rejects(
      pool.renew(
        second.sellerNodeId,
        row.stored.snapshot.channelId,
        { ...row.terms, expiresAt: row.terms.expiresAt + 1 },
        retire,
      ),
      { code: SESSION_CODES.BINDING },
    );
  assert.deepEqual(await pool.list(), before);
  assert.equal(rig.financial.vm.sends(), sends);
});
