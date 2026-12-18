import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { batchSessionPathsIn } from '@gyblos/config/home-payments';
import { withdrawBuyerChannel } from '@gyblos/node/buyer-withdraw-channel';
import {
  BATCH_RENEWAL_STATE,
  inspectBatchSession,
  openBatchBuyerBackend,
  openBatchSellerBackend,
} from '@gyblos/payments-upto/batch-session';
import type { PaymentSessionTerms } from '@gyblos/protocol/payment-session';

import { batchRecoveryRig } from './support/batch-recovery';

void test('withdrawing a retired generation grows the journal by less than its reserve', async (t) => {
  const rig = await batchRecoveryRig(t);
  const home = { GYBLOS_HOME: rig.financial.root };
  const retired = (await inspectBatchSession(rig.options.paths))!.snapshot;
  const renewed: PaymentSessionTerms = {
    ...rig.financial.terms,
    expiresAt: rig.financial.terms.expiresAt + 3_600_000,
  };
  const backend = await openBatchBuyerBackend({ ...rig.options });
  assert.ok(backend.renew);
  await backend.renew(retired.channelId, renewed, false, true);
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
  const before = Buffer.byteLength(
    await readFile(rig.options.paths.state, 'utf8'),
  );
  let step: string | undefined;
  for (let attempt = 0; attempt < 4; attempt++) {
    step = (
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
      })
    )?.step;
    if (step === 'distributed' || step === 'nothing') break;
    rig.grace();
  }
  assert.equal(step, 'distributed');
  const after = Buffer.byteLength(
    await readFile(rig.options.paths.state, 'utf8'),
  );
  assert.ok(
    after - before < BATCH_RENEWAL_STATE.retiredWithdrawalBytes,
    `withdrawal grew the journal by ${after - before} bytes`,
  );
});
