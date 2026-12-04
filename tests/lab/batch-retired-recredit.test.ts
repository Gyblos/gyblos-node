import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import {
  batchPoolPathsIn,
  batchSessionPathsIn,
} from '@gyblos/config/home-payments';
import {
  createBatchBuyer,
  createBatchSeller,
  inspectBatchSession,
  openBatchBuyerBackend,
  openBatchBuyerPool,
  openBatchSellerBackend,
  recoverBatchPool,
} from '@gyblos/payments-upto/batch-session';
import type { PaymentSessionTerms } from '@gyblos/protocol/payment-session';

import { batchRecoveryRig } from '../support/batch-recovery';

void test('a retired refund already credited is not credited again from a tampered journal', async (t) => {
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
  await usedBuyer.dispose();
  await usedSeller.dispose();
  const retired = (await inspectBatchSession(rig.options.paths))!.snapshot;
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
  const pool = await openBatchBuyerPool({
    paths: poolPaths,
    totalDepositAtomic: '2000',
    now: rig.options.now,
    backend: async () =>
      assert.fail('budget inspection must not open a backend'),
  });
  await pool.begin(renewed.sellerNodeId, '56'.repeat(16));
  await pool.dispose();
  const catalogRow = async () =>
    JSON.parse(await readFile(poolPaths.state, 'utf8')).entries[0]
      .priorSpentAtomic ?? '0';
  assert.equal(await catalogRow(), '40');
  const withdraw = () =>
    recoverBatchPool({
      ...rig.options,
      paths: poolPaths,
      channelId: retired.channelId,
    });
  const findRetired = (results: Awaited<ReturnType<typeof withdraw>>) =>
    results.find((result) => result.channelId === retired.channelId);
  await withdraw();
  await withdraw();
  rig.grace();
  await withdraw();
  const done = await withdraw();
  assert.equal(findRetired(done)?.settlement?.chargedAtomic, '0');
  assert.equal(await catalogRow(), '0', 'the proven refund is credited once');
  const journal = await rig.read();
  const archived = journal.history.find(
    (entry: { channelId?: string }) => entry.channelId === retired.channelId,
  );
  const unprovenId = 'SysvarRent111111111111111111111111111111111';
  const unproven = JSON.parse(
    JSON.stringify(archived).split(retired.channelId).join(unprovenId),
  );
  unproven.terms.expiresAt = archived.terms.expiresAt - 60_000;
  unproven.settlement = {
    channelId: unprovenId,
    chargedAtomic: '0',
    refundedAtomic: unproven.terms.depositAtomic,
    transaction: 'tampered-unproven-settlement',
  };
  unproven.state = 'closed';
  unproven.pending = {};
  journal.history.unshift(unproven);
  await writeFile(rig.options.paths.state, JSON.stringify(journal));
  const catalog = JSON.parse(await readFile(poolPaths.state, 'utf8'));
  catalog.entries[0].priorSpentAtomic = '40';
  await writeFile(poolPaths.state, JSON.stringify(catalog));
  const again = await withdraw();
  assert.equal(findRetired(again)?.settlement?.chargedAtomic, '0');
  assert.equal(
    await catalogRow(),
    '40',
    'an already-credited refund is not credited again',
  );
  await withdraw();
  assert.equal(
    await catalogRow(),
    '40',
    'a repeated run does not drain the row',
  );
  await recoverBatchPool({ ...rig.options, paths: poolPaths });
  assert.equal(
    await catalogRow(),
    '40',
    'an unfiltered run does not drain the row',
  );
});
