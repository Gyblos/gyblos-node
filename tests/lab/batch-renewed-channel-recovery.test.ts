import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import {
  batchPoolPathsIn,
  batchSessionPathsIn,
} from '@gyblos/config/home-payments';
import { buyerRecoveryChannels } from '@gyblos/node/buyer-recovery-channels';
import { withdrawBuyerChannel } from '@gyblos/node/buyer-withdraw-channel';
import {
  batchFacilitatorFor,
  createBatchBuyer,
  createBatchSeller,
  inspectBatchSession,
  openBatchBuyerBackend,
  openBatchBuyerPool,
  openBatchSellerBackend,
  recoverBatchPool,
} from '@gyblos/payments-upto/batch-session';
import {
  PaymentSessionError,
  SESSION_CODES,
  SESSION_STATES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { batchRecoveryRig } from '../support/batch-recovery';

void test('a renewed single channel is listed and withdrawn alone, after its first generation settled', async (t) => {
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

void test('an earlier settled renewal does not block reconciling a retired credit', async (t) => {
  const rig = await batchRecoveryRig(t);
  const poolPaths = batchPoolPathsIn({ GYBLOS_HOME: rig.financial.root });
  const usedBuyer = await createBatchBuyer(rig.financial.buyerOptions);
  const usedSeller = await createBatchSeller(rig.financial.sellerOptions);
  const request = {
    requestId: '12'.repeat(16),
    requestDigest: '34'.repeat(32),
    maxAtomic: '200',
  };
  await usedBuyer.begin(request);
  await usedSeller.reserve(request, rig.financial.terms.buyerNodeId);
  const bill = await usedSeller.finish(request.requestId, '40');
  const voucher = await usedBuyer.approve(bill, '40');
  await usedSeller.accept(bill, voucher, rig.financial.terms.buyerNodeId);
  await usedBuyer.acknowledge(request.requestId);
  await usedSeller.close();
  await usedBuyer.dispose();
  await usedSeller.dispose();
  await rig.recover();
  const first = (await inspectBatchSession(rig.options.paths))!.snapshot;
  assert.equal(first.state, SESSION_STATES.CLOSED);
  const renewed: PaymentSessionTerms = {
    ...rig.financial.terms,
    expiresAt: rig.financial.terms.expiresAt + 3_600_000,
  };
  const backend = await openBatchBuyerBackend({ ...rig.options });
  assert.ok(backend.renew);
  await backend.renew(first.channelId, renewed, '2000', false, false);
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
  const second = (await inspectBatchSession(rig.options.paths))!.snapshot;
  const usedRenewedBuyer = await createBatchBuyer({
    ...rig.financial.buyerOptions,
    terms: renewed,
  });
  const usedRenewedSeller = await createBatchSeller({
    ...rig.financial.sellerOptions,
    terms: renewed,
    paths: batchSessionPathsIn(
      { GYBLOS_HOME: join(rig.financial.root, 'renewed') },
      'seller',
    ),
    facilitator: batchFacilitatorFor(rig.financial.vm.signer, renewed),
  });
  const renewedRequest = {
    requestId: '56'.repeat(16),
    requestDigest: '78'.repeat(32),
    maxAtomic: '200',
  };
  await usedRenewedBuyer.begin(renewedRequest);
  await usedRenewedSeller.reserve(
    renewedRequest,
    rig.financial.terms.buyerNodeId,
  );
  const renewedBill = await usedRenewedSeller.finish(
    renewedRequest.requestId,
    '40',
  );
  const renewedVoucher = await usedRenewedBuyer.approve(renewedBill, '40');
  await usedRenewedSeller.accept(
    renewedBill,
    renewedVoucher,
    rig.financial.terms.buyerNodeId,
  );
  await usedRenewedBuyer.acknowledge(renewedRequest.requestId);
  await usedRenewedBuyer.dispose();
  await usedRenewedSeller.dispose();
  const third: PaymentSessionTerms = {
    ...rig.financial.terms,
    expiresAt: rig.financial.terms.expiresAt + 7_200_000,
  };
  await backend.renew(second.channelId, third, '2000', false, true);
  const journal = await rig.read();
  assert.equal(journal.history.length, 2);
  const retiredChannelId = journal.history[1].channelId;
  const poolOptions = {
    paths: poolPaths,
    totalDepositAtomic: '2000',
    now: rig.options.now,
    backend: async () => assert.fail('no backend'),
  };
  const pool = await openBatchBuyerPool(poolOptions);
  await pool.begin(rig.financial.terms.sellerNodeId, '9a'.repeat(16));
  await pool.dispose();
  const withdraw = () =>
    recoverBatchPool({
      ...rig.options,
      paths: poolPaths,
      channelId: retiredChannelId,
    });
  await withdraw();
  await withdraw();
  rig.grace();
  await withdraw();
  const done = await withdraw();
  assert.equal(
    done.find((result) => result.channelId === retiredChannelId)?.settlement
      ?.chargedAtomic,
    '0',
  );
  const catalog = JSON.parse(await readFile(poolPaths.state, 'utf8'));
  catalog.entries[0].priorSpentAtomic = '80';
  await writeFile(poolPaths.state, JSON.stringify(catalog));
  await assert.rejects(
    openBatchBuyerPool(poolOptions),
    (error: unknown) =>
      error instanceof PaymentSessionError &&
      error.code === SESSION_CODES.UNVERIFIED,
  );
  await withdraw();
  const after = JSON.parse(await readFile(poolPaths.state, 'utf8'));
  assert.equal(after.entries[0].priorSpentAtomic, '40');
  const reopened = await openBatchBuyerPool(poolOptions);
  t.after(() => reopened.dispose());
  assert.ok(await reopened.budget());
});
