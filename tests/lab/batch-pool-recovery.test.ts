// Checks real pooled batch recovery and financial credit; no seller remains running during recovery.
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
  renewBatchSession,
} from '@gyblos/payments-upto/batch-session';
import {
  PaymentSessionError,
  SESSION_CODES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { batchRecoveryRig } from '../support/batch-recovery';

void test('pool recovery keeps two deposits committed until each independently verified refund', async (t) => {
  const rig = await batchRecoveryRig(t);
  const paths = batchPoolPathsIn({ GYBLOS_HOME: rig.financial.root });
  const options = {
    paths,
    totalDepositAtomic: '2000',
    now: rig.options.now,
    backend: async (child: typeof rig.options.paths) =>
      openBatchBuyerBackend({
        ...rig.options,
        paths: child,
      }),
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
  const sellerBackend = openBatchSellerBackend({
    ...rig.options,
    paths: batchSessionPathsIn(
      { GYBLOS_HOME: join(rig.financial.root, 'second') },
      'seller',
    ),
    feePayer: rig.financial.vm.feePayer,
    authorizer: rig.financial.vm.authorizer,
    signer: rig.financial.vm.signer,
  });
  const seller = await sellerBackend.create(second, payload);
  await seller.open(payload);
  await buyer.dispose();
  await seller.dispose();
  assert.deepEqual(await pool.budget(), {
    committedAtomic: '2000',
    availableAtomic: '0',
  });
  const channels = (await pool.list())
    .map((row) => row.stored!.snapshot.channelId)
    .sort();
  await pool.dispose();
  const recover = () => recoverBatchPool({ ...rig.options, paths });
  const first = await recover();
  assert.equal(first.length, 2);
  assert.ok(first.every((result) => result.settlement === null));
  pool = await openBatchBuyerPool(options);
  assert.deepEqual(await pool.budget(), {
    committedAtomic: '2000',
    availableAtomic: '0',
  });
  await pool.dispose();
  rig.grace();
  await recover();
  const settled = await recover();
  assert.ok(
    settled.every((result) => result.settlement?.refundedAtomic === '1000'),
  );
  pool = await openBatchBuyerPool(options);
  t.after(pool.dispose);
  assert.deepEqual(await pool.budget(), {
    committedAtomic: '0',
    availableAtomic: '2000',
  });
  const restored = await pool.list();
  assert.equal(restored.length, 2);
  assert.deepEqual(
    restored.map((row) => row.stored!.snapshot.channelId).sort(),
    channels,
  );
  assert.ok(restored.every((row) => !row.uncertain && row.requestId === null));
});

void test('pool does not credit a native refund whose final proof is temporarily unavailable', async (t) => {
  const rig = await batchRecoveryRig(t);
  const paths = batchPoolPathsIn({ GYBLOS_HOME: rig.financial.root });
  const options = {
    paths,
    totalDepositAtomic: '1000',
    now: rig.options.now,
    backend: async () => assert.fail('Recovery must not open another channel'),
  };
  const recover = () =>
    recoverBatchPool({ ...rig.options, paths, waitForFinal: false });
  await recover();
  await recover();
  rig.grace();
  rig.local.beforeSend(async () => {
    rig.local.hideOriginal(true);
  });
  const waiting = await recover();
  assert.equal(waiting[0]?.settlement, null);
  let pool = await openBatchBuyerPool(options);
  assert.deepEqual(await pool.budget(), {
    committedAtomic: '1000',
    availableAtomic: '0',
  });
  await pool.dispose();
  const sends = rig.financial.vm.sends();
  rig.local.hideOriginal(false);
  assert.equal((await recover())[0]?.settlement?.refundedAtomic, '1000');
  assert.equal(rig.financial.vm.sends(), sends);
  pool = await openBatchBuyerPool(options);
  t.after(pool.dispose);
  assert.deepEqual(await pool.budget(), {
    committedAtomic: '0',
    availableAtomic: '1000',
  });
});

void test('pool recovery reaches the chain when a renewed journal carries prior spend', async (t) => {
  const rig = await batchRecoveryRig(t);
  const paths = batchPoolPathsIn({ GYBLOS_HOME: rig.financial.root });
  const service = await createBatchSeller(rig.financial.sellerOptions);
  const first = await service.close();
  await service.dispose();
  const stale = await createBatchBuyer(rig.financial.buyerOptions);
  await stale.reconcile(rig.financial.observe);
  await stale.dispose();
  const next = {
    ...rig.financial.terms,
    expiresAt: rig.financial.terms.expiresAt + 1,
  };
  const renewal = {
    expectedChannelId: first.channelId,
    terms: next,
    now: rig.options.now,
    observe: rig.financial.observe,
    totalBudgetAtomic: '1000',
  };
  await renewBatchSession({ ...renewal, paths: rig.options.paths });
  await renewBatchSession({
    ...renewal,
    paths: rig.financial.sellerOptions.paths,
  });
  const buyer = await createBatchBuyer({
    ...rig.financial.buyerOptions,
    terms: next,
  });
  const seller = await createBatchSeller({
    ...rig.financial.sellerOptions,
    terms: next,
  });
  await seller.open(await buyer.open());
  const settled = await seller.close();
  await buyer.dispose();
  await seller.dispose();
  const results = await recoverBatchPool({ ...rig.options, paths });
  assert.equal(results.length, 1);
  assert.equal(results[0]!.channelId, settled.channelId);
  assert.deepEqual(results[0]!.settlement, settled);
  const journal = JSON.parse(await readFile(rig.options.paths.state, 'utf8'));
  assert.equal(journal.state, 'closed');
  assert.equal(journal.settlement.transaction, settled.transaction);
  assert.equal(journal.history.length, 1);
  assert.equal(journal.history[0].settlement.transaction, first.transaction);
});

void test('pool recovery reconciles a journal from the chain when the catalog claims its refund', async (t) => {
  const rig = await batchRecoveryRig(t);
  const paths = batchPoolPathsIn({ GYBLOS_HOME: rig.financial.root });
  const options = {
    paths,
    totalDepositAtomic: '2000',
    now: rig.options.now,
    backend: async (child: typeof rig.options.paths) =>
      openBatchBuyerBackend({
        ...rig.options,
        paths: child,
      }),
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
  const sellerBackend = openBatchSellerBackend({
    ...rig.options,
    paths: batchSessionPathsIn(
      { GYBLOS_HOME: join(rig.financial.root, 'second') },
      'seller',
    ),
    feePayer: rig.financial.vm.feePayer,
    authorizer: rig.financial.vm.authorizer,
    signer: rig.financial.vm.signer,
  });
  const seller = await sellerBackend.create(second, payload);
  await seller.open(payload);
  const settled = await seller.close();
  await buyer.dispose();
  await seller.dispose();
  await pool.dispose();
  const catalog = JSON.parse(await readFile(paths.state, 'utf8'));
  const row = catalog.entries.find(
    (entry: { terms: PaymentSessionTerms }) =>
      entry.terms.sellerNodeId === second.sellerNodeId,
  );
  row.refundedAtomic = '1000';
  await writeFile(paths.state, JSON.stringify(catalog));
  rig.grace();
  const results = await recoverBatchPool({ ...rig.options, paths });
  assert.equal(results.length, 2);
  assert.ok(
    results.some(
      (result) => result.settlement?.transaction === settled.transaction,
    ),
  );
  rig.grace();
  const done = await recoverBatchPool({ ...rig.options, paths });
  assert.ok(
    done.every((result) => result.settlement?.refundedAtomic === '1000'),
  );
  pool = await openBatchBuyerPool(options);
  t.after(pool.dispose);
  assert.deepEqual(await pool.budget(), {
    committedAtomic: '0',
    availableAtomic: '2000',
  });
});

void test('a catalog gap beyond the retired watermark is refused instead of credited', async (t) => {
  const rig = await batchRecoveryRig(t);
  const paths = batchPoolPathsIn({ GYBLOS_HOME: rig.financial.root });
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
  const poolOptions = {
    paths,
    totalDepositAtomic: '2000',
    now: rig.options.now,
    backend: async () =>
      assert.fail('budget inspection must not open a backend'),
  };
  const pool = await openBatchBuyerPool(poolOptions);
  await pool.begin(renewed.sellerNodeId, '56'.repeat(16));
  await pool.dispose();
  const withdraw = () =>
    recoverBatchPool({ ...rig.options, paths, channelId: retired.channelId });
  const requested = await withdraw();
  assert.equal(
    requested.find((result) => result.channelId === retired.channelId)
      ?.settlement,
    null,
  );
  const catalog = JSON.parse(await readFile(paths.state, 'utf8'));
  catalog.entries[0].priorSpentAtomic = '1040';
  await writeFile(paths.state, JSON.stringify(catalog));
  await assert.rejects(
    openBatchBuyerPool(poolOptions),
    (error: unknown) =>
      error instanceof PaymentSessionError &&
      error.code === SESSION_CODES.UNVERIFIED,
  );
  rig.grace();
  await withdraw();
  const done = await withdraw();
  assert.equal(
    done.find((result) => result.channelId === retired.channelId)?.settlement
      ?.chargedAtomic,
    '0',
  );
  const after = JSON.parse(await readFile(paths.state, 'utf8'));
  assert.equal(
    after.entries[0].priorSpentAtomic,
    '1040',
    'only the proven difference may be credited',
  );
  await assert.rejects(
    openBatchBuyerPool(poolOptions),
    (error: unknown) =>
      error instanceof PaymentSessionError &&
      error.code === SESSION_CODES.UNVERIFIED,
  );
});
