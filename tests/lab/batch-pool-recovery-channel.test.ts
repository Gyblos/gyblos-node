import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';

import {
  batchPoolPathsIn,
  batchSessionPathsIn,
} from '@gyblos/config/home-payments';
import { buyerRecoveryChannels } from '@gyblos/node/buyer-recovery-channels';
import {
  openBatchBuyerBackend,
  openBatchBuyerPool,
  openBatchSellerBackend,
  recoverBatchPool,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_STATES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { batchRecoveryRig } from '../support/batch-recovery';

void test('recovering one channel never touches the buyer’s other live channel', async (t) => {
  const rig = await batchRecoveryRig(t);
  const paths = batchPoolPathsIn({ GYBLOS_HOME: rig.financial.root });
  const options = {
    paths,
    totalDepositAtomic: '2000',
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
  const backend = await pool.backend(second.sellerNodeId);
  const buyer = await backend.create(second);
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
  const rows = await pool.list();
  await pool.dispose();
  const target = rows.find(
    (row) => row.terms.sellerNodeId !== second.sellerNodeId,
  )!.stored!.snapshot.channelId;
  const live = rows.find(
    (row) => row.terms.sellerNodeId === second.sellerNodeId,
  )!.stored!.snapshot.channelId;
  const home = { GYBLOS_HOME: rig.financial.root };
  const open = await buyerRecoveryChannels(home);
  assert.deepEqual(
    open.map((row) => row.channelId).sort(),
    [target, live].sort(),
  );
  assert.ok(open.every((row) => row.open && row.spentAtomic === '0'));
  const recover = () =>
    recoverBatchPool({ ...rig.options, paths, channelId: target });
  const before = rig.financial.vm.sends();
  const first = await recover();
  assert.deepEqual(
    first.map((result) => result.channelId),
    [target],
  );
  const closing = rig.financial.vm.sends();
  assert.ok(closing > before);
  rig.grace();
  await recover();
  const settled = await recover();
  assert.deepEqual(
    settled.map((result) => result.channelId),
    [target],
  );
  assert.equal(settled[0]?.settlement?.refundedAtomic, '1000');
  const after = new Map(
    (await buyerRecoveryChannels(home)).map((row) => [row.channelId, row.open]),
  );
  assert.equal(after.get(target), false);
  assert.equal(after.get(live), true);
  pool = await openBatchBuyerPool(options);
  t.after(pool.dispose);
  const listed = await pool.list();
  const untouched = listed.find(
    (row) => row.stored?.snapshot.channelId === live,
  );
  assert.equal(untouched?.stored?.snapshot.state, SESSION_STATES.OPEN);
  assert.equal(untouched?.refundedAtomic, '0');
  assert.deepEqual(await pool.budget(), {
    committedAtomic: '1000',
    availableAtomic: '1000',
  });
});
