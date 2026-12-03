import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';

import { batchSessionPathsIn } from '@gyblos/config/home-payments';
import { buyerRecoveryChannels } from '@gyblos/node/buyer-recovery-channels';
import { withdrawBuyerChannel } from '@gyblos/node/buyer-withdraw-channel';
import {
  inspectBatchSession,
  openBatchBuyerBackend,
  openBatchSellerBackend,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_STATES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { batchRecoveryRig } from '../support/batch-recovery';

void test('a retired generation is neither listed nor withdrawn, and only its replacement is shown as open', async (t) => {
  const rig = await batchRecoveryRig(t);
  const home = { GYBLOS_HOME: rig.financial.root };
  const retired = (await inspectBatchSession(rig.options.paths))!.snapshot;
  assert.equal(retired.state, SESSION_STATES.OPEN);
  const renewed: PaymentSessionTerms = {
    ...rig.financial.terms,
    expiresAt: rig.financial.terms.expiresAt + 3_600_000,
  };
  const backend = await openBatchBuyerBackend({ ...rig.options });
  assert.ok(backend.renew);
  await backend.renew(retired.channelId, renewed, '2000', false, true);
  const buyer = await backend.create(renewed);
  const payload = await buyer.open();
  const seller = await openBatchSellerBackend({
    ...rig.options,
    paths: batchSessionPathsIn(
      { GYBLOS_HOME: join(rig.financial.root, 'replacement') },
      'seller',
    ),
    feePayer: rig.financial.vm.feePayer,
    authorizer: rig.financial.vm.authorizer,
    signer: rig.financial.vm.signer,
  }).create(renewed, payload);
  await seller.open(payload);
  await buyer.dispose();
  await seller.dispose();
  const stored = (await inspectBatchSession(rig.options.paths))!;
  assert.deepEqual(stored.retiredSellerNodeIds, [renewed.sellerNodeId]);
  const current = stored.snapshot;
  assert.notEqual(current.channelId, retired.channelId);
  assert.deepEqual(
    (await buyerRecoveryChannels(home)).map((row) => [row.channelId, row.open]),
    [[current.channelId, true]],
  );
  const sends = rig.financial.vm.sends();
  assert.equal(
    await withdrawBuyerChannel({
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
      channelId: retired.channelId,
    }),
    null,
  );
  assert.equal(rig.financial.vm.sends(), sends);
});
