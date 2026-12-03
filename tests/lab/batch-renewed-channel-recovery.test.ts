import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';

import {
  batchPoolPathsIn,
  batchSessionPathsIn,
} from '@gyblos/config/home-payments';
import { buyerRecoveryChannels } from '@gyblos/node/buyer-recovery-channels';
import { withdrawBuyerChannel } from '@gyblos/node/buyer-withdraw-channel';
import {
  inspectBatchPool,
  inspectBatchSession,
  openBatchBuyerBackend,
  openBatchSellerBackend,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_STATES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { batchRecoveryRig } from '../support/batch-recovery';

void test('a renewed single channel is listed and withdrawn from its own journal while the pool still refuses it', async (t) => {
  const rig = await batchRecoveryRig(t);
  const home = { GYBLOS_HOME: rig.financial.root };
  const first = await rig.recover();
  rig.grace();
  await rig.recover();
  await rig.recover();
  const settled = await inspectBatchSession(rig.options.paths);
  assert.equal(settled?.snapshot.state, SESSION_STATES.CLOSED);
  const renewed: PaymentSessionTerms = {
    ...rig.financial.terms,
    expiresAt: rig.financial.terms.expiresAt + 3_600_000,
  };
  const backend = await openBatchBuyerBackend({ ...rig.options });
  assert.ok(backend.renew);
  await backend.renew(first!.channelId, renewed, '2000');
  const buyer = await backend.create(renewed);
  const payload = await buyer.open();
  const seller = await openBatchSellerBackend({
    ...rig.options,
    paths: batchSessionPathsIn(
      { GYBLOS_HOME: join(rig.financial.root, 'renewed') },
      'seller',
    ),
    feePayer: rig.financial.vm.feePayer,
    authorizer: rig.financial.vm.authorizer,
    signer: rig.financial.vm.signer,
  }).create(renewed, payload);
  await seller.open(payload);
  await buyer.dispose();
  await seller.dispose();
  const current = (await inspectBatchSession(rig.options.paths))!.snapshot;
  assert.notEqual(current.channelId, first!.channelId);
  assert.equal(current.state, SESSION_STATES.OPEN);
  await assert.rejects(inspectBatchPool(batchPoolPathsIn(home)));
  const listed = await buyerRecoveryChannels(home);
  assert.deepEqual(
    listed.map((row) => [row.channelId, row.open, row.depositAtomic]),
    [[current.channelId, true, '1000']],
  );
  const withdraw = (channelId: string) =>
    withdrawBuyerChannel({
      environment: home,
      payer: rig.options.payer,
      rpcUrl: rig.options.rpcUrl,
      rpc: rig.options.rpc,
      now: rig.options.now,
      sleep: rig.options.sleep,
      policy: {
        network: rig.financial.terms.network,
        mint: rig.financial.terms.mint,
      },
      channelId,
    });
  const sends = rig.financial.vm.sends();
  assert.equal(await withdraw(first!.channelId), null);
  assert.equal(rig.financial.vm.sends(), sends);
  assert.equal(
    (await withdraw(current.channelId))?.channelId,
    current.channelId,
  );
  rig.grace();
  await withdraw(current.channelId);
  const done = await withdraw(current.channelId);
  assert.equal(done?.settlement?.refundedAtomic, '1000');
  assert.equal(
    (await inspectBatchSession(rig.options.paths))?.snapshot.state,
    SESSION_STATES.CLOSED,
  );
  assert.deepEqual(
    (await buyerRecoveryChannels(home)).map((row) => row.open),
    [false],
  );
});
