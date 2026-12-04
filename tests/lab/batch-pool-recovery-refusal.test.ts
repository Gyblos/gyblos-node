import assert from 'node:assert/strict';
import { chmod, readFile, unlink, writeFile } from 'node:fs/promises';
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
  inspectBatchSession,
  openBatchBuyerBackend,
  openBatchBuyerPool,
  openBatchSellerBackend,
  recoverBatchPool,
} from '@gyblos/payments-upto/batch-session';
import {
  PaymentSessionError,
  SESSION_CODES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import { batchRecoveryRig } from '../support/batch-recovery';

void test('pool recovery reconciles journals from the chain when the catalog file is corrupt', async (t) => {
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
  const refused = (results: Awaited<ReturnType<typeof recover>>) =>
    results.some(
      (result) =>
        result.step === WITHDRAW_STEPS.FAILED && result.channelId === '',
    );
  await writeFile(paths.state, 'not-json');
  await recover();
  rig.grace();
  await recover();
  const corrupt = await recover();
  assert.ok(settled(corrupt));
  assert.ok(refused(corrupt));
  assert.ok(
    records.some(
      (record) =>
        record.phase === 'catalog' &&
        record.code === 'BATCH_POOL_CATALOG_REFUSED' &&
        record.cause === 'syntax',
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
  records.length = 0;
  await chmod(paths.state, 0o644);
  const unreadable = await recover();
  assert.ok(settled(unreadable));
  assert.ok(
    unreadable.some(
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
  await recoverBatchPool({ ...rig.options, paths });
  rig.grace();
  await recoverBatchPool({ ...rig.options, paths });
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

void test('pool recovery refuses a catalog whose every journal is gone', async (t) => {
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
  await assert.rejects(
    recoverBatchPool({ ...rig.options, paths }),
    (error: unknown) =>
      error instanceof PaymentSessionError &&
      error.code === SESSION_CODES.UNVERIFIED,
  );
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
  await writeFile(paths.state, 'not-json');
  await writeFile(join(paths.directory, BATCH_POOL_FILES.channels), 'x');
  await recoverBatchPool({ ...rig.options, paths });
  rig.grace();
  await recoverBatchPool({ ...rig.options, paths });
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

void test('a refused catalog still recovers a retired generation when the current generation fails', async (t) => {
  const rig = await batchRecoveryRig(t);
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
  const current = (await inspectBatchSession(rig.options.paths))!.snapshot;
  const paths = batchPoolPathsIn({ GYBLOS_HOME: rig.financial.root });
  const pool = await openBatchBuyerPool({
    paths,
    totalDepositAtomic: '2000',
    now: rig.options.now,
    backend: async () => assert.fail('no backend'),
  });
  await pool.dispose();
  await writeFile(paths.state, '{');
  const failing = new Proxy(rig.options.rpc, {
    get(target, prop, recv) {
      const value = Reflect.get(target, prop, recv);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if (args.some((arg) => String(arg) === current.channelId))
          return {
            send: async () => {
              throw new Error('current generation RPC down');
            },
          };
        return value.apply(target, args);
      };
    },
  }) as typeof rig.options.rpc;
  const sends = rig.financial.vm.sends();
  const results = await recoverBatchPool({
    ...rig.options,
    rpc: failing,
    paths,
  });
  const retiredRow = results.find(
    (result) => result.channelId === retired.channelId,
  );
  assert.ok(retiredRow, 'the retired generation is still attempted');
  assert.equal(retiredRow.failure, null);
  assert.ok(
    results.some(
      (result) =>
        result.channelId === current.channelId &&
        result.step === WITHDRAW_STEPS.FAILED,
    ),
  );
  assert.equal(rig.financial.vm.sends(), sends + 1);
});

void test('a retired credit is not skipped when the same run publishes the catalog', async (t) => {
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
  const current = (await inspectBatchSession(rig.options.paths))!.snapshot;
  await assert.rejects(readFile(poolPaths.state), { code: 'ENOENT' });
  const withdraw = () => recoverBatchPool({ ...rig.options, paths: poolPaths });
  await withdraw();
  rig.grace();
  await withdraw();
  const done = await withdraw();
  for (const channelId of [retired.channelId, current.channelId]) {
    assert.equal(
      done.find((result) => result.channelId === channelId)?.settlement
        ?.chargedAtomic,
      '0',
    );
  }
  const catalog = JSON.parse(await readFile(poolPaths.state, 'utf8'));
  assert.equal(catalog.entries[0].priorSpentAtomic, undefined);
  const pool = await openBatchBuyerPool({
    paths: poolPaths,
    totalDepositAtomic: '2000',
    now: rig.options.now,
    backend: async () => assert.fail('no backend'),
  });
  t.after(() => pool.dispose());
  assert.ok(await pool.budget());
});
