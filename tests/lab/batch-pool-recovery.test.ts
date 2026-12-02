// Checks real pooled batch recovery and financial credit; no seller remains running during recovery.
import assert from 'node:assert/strict';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import {
  BATCH_POOL_FILES,
  batchPoolChannelPaths,
  batchPoolPathsIn,
  batchSessionPathsIn,
} from '@gyblos/config/home-payments';
import { WITHDRAW_STEPS } from '@gyblos/payments-upto';
import {
  createBatchBuyer,
  createBatchSeller,
  openBatchBuyerBackend,
  openBatchBuyerPool,
  openBatchSellerBackend,
  recoverBatchPool,
  renewBatchSession,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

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
  const recover = () => recoverBatchPool({ ...rig.options, paths });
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

void test('pool recovery reaches the chain when a renewed journal fails catalog import', async (t) => {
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

void test('pool recovery reconciles journals from the chain when the catalog file is corrupt', async (t) => {
  const rig = await batchRecoveryRig(t);
  const paths = batchPoolPathsIn({ GYBLOS_HOME: rig.financial.root });
  rig.grace();
  const channelId = rig.financial.buyer.snapshot().channelId;
  const records: DiagnosticRecord[] = [];
  const recover = () =>
    recoverBatchPool({
      ...rig.options,
      paths,
      diagnostics: (record) => {
        records.push(record);
      },
    });
  const settled = (results: Awaited<ReturnType<typeof recover>>) =>
    results.some(
      (result) =>
        result.channelId === channelId &&
        result.settlement?.refundedAtomic === '1000',
    );
  await writeFile(paths.state, 'not-json');
  const corrupt = await recover();
  assert.ok(settled(corrupt));
  assert.ok(
    corrupt.some(
      (result) =>
        result.step === WITHDRAW_STEPS.FAILED &&
        result.channelId === '' &&
        result.failure === SESSION_CODES.UNAVAILABLE,
    ),
  );
  assert.ok(
    records.some(
      (record) =>
        record.phase === 'catalog' &&
        record.code === 'BATCH_POOL_CATALOG_REFUSED',
    ),
  );
  records.length = 0;
  await writeFile(paths.state, JSON.stringify({ version: 0, entries: [] }));
  const invalid = await recover();
  assert.ok(settled(invalid));
  assert.ok(
    invalid.some(
      (result) =>
        result.step === WITHDRAW_STEPS.FAILED &&
        result.channelId === '' &&
        result.failure === SESSION_CODES.INVALID,
    ),
  );
  assert.ok(
    records.some(
      (record) =>
        record.phase === 'catalog' && record.code === SESSION_CODES.INVALID,
    ),
  );
});

void test('pool recovery reconciles healthy journals when a pooled journal is corrupt', async (t) => {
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
  const pool = await openBatchBuyerPool(options);
  await pool.allocate({
    ...rig.financial.terms,
    sellerNodeId: '56'.repeat(32),
  });
  await pool.dispose();
  await writeFile(
    batchPoolChannelPaths(paths, '56'.repeat(32)).state,
    'corrupt',
  );
  rig.grace();
  const results = await recoverBatchPool({ ...rig.options, paths });
  assert.equal(results.length, 3);
  assert.ok(
    results.some((result) => result.settlement?.refundedAtomic === '1000'),
  );
  assert.equal(
    results.filter((result) => result.step === WITHDRAW_STEPS.FAILED).length,
    2,
  );
});

void test('pool recovery reports the catalog refusal when every journal is gone', async (t) => {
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
  const pool = await openBatchBuyerPool(options);
  await pool.allocate({
    ...rig.financial.terms,
    sellerNodeId: '56'.repeat(32),
  });
  await pool.dispose();
  await unlink(rig.options.paths.state);
  await unlink(batchPoolChannelPaths(paths, '56'.repeat(32)).state);
  const results = await recoverBatchPool({ ...rig.options, paths });
  assert.equal(results.length, 1);
  assert.equal(results[0]!.step, WITHDRAW_STEPS.FAILED);
  assert.equal(results[0]!.failure, SESSION_CODES.UNVERIFIED);
  assert.equal(results[0]!.channelId, '');
});

void test('pool recovery names the journal a hint cannot bind', async (t) => {
  const rig = await batchRecoveryRig(t);
  const paths = batchPoolPathsIn({ GYBLOS_HOME: rig.financial.root });
  const channelId = rig.financial.buyer.snapshot().channelId;
  await writeFile(paths.state, 'not-json');
  const results = await recoverBatchPool({
    ...rig.options,
    paths,
    payer: rig.financial.vm.feePayer,
  });
  assert.equal(results.length, 2);
  assert.equal(results[0]!.channelId, channelId);
  assert.equal(results[0]!.failure, SESSION_CODES.BINDING);
});

void test('pool recovery still reconciles the legacy journal when channel enumeration fails', async (t) => {
  const rig = await batchRecoveryRig(t);
  const paths = batchPoolPathsIn({ GYBLOS_HOME: rig.financial.root });
  rig.grace();
  await writeFile(paths.state, 'not-json');
  await writeFile(join(paths.directory, BATCH_POOL_FILES.channels), 'x');
  const results = await recoverBatchPool({ ...rig.options, paths });
  assert.equal(results.length, 3);
  assert.ok(
    results.some((result) => result.settlement?.refundedAtomic === '1000'),
  );
  assert.equal(
    results.filter((result) => result.step === WITHDRAW_STEPS.FAILED).length,
    2,
  );
});
