import assert from 'node:assert/strict';
import { chmod, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import {
  BATCH_POOL_FILES,
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import { WITHDRAW_STEPS } from '@gyblos/payments-upto';
import {
  openBatchBuyerBackend,
  openBatchBuyerPool,
  recoverBatchPool,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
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
