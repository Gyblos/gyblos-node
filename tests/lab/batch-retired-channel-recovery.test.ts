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
  createBatchBuyer,
  createBatchSeller,
  inspectBatchPool,
  inspectBatchSession,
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

void test('a retired generation is withdrawn without touching its replacement', async (t) => {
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
  const result = await withdrawBuyerChannel({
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
  });
  assert.equal(result?.channelId, retired.channelId);
  assert.equal(rig.financial.vm.sends(), sends + 1);
  assert.equal(
    (await inspectBatchSession(rig.options.paths))?.snapshot.state,
    SESSION_STATES.OPEN,
  );
});

void test('a seller-absent retired generation resumes after restart and credits only its proven charge', async (t) => {
  const rig = await batchRecoveryRig(t);
  const home = { GYBLOS_HOME: rig.financial.root };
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
  assert.equal(retired.cumulativeAtomic, '40');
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
  const poolOptions = {
    paths: batchPoolPathsIn({ GYBLOS_HOME: rig.financial.root }),
    totalDepositAtomic: '2000',
    now: rig.options.now,
    backend: async () =>
      assert.fail('budget inspection must not open a backend'),
  };
  let pool = await openBatchBuyerPool(poolOptions);
  const uncertainRequestId = '56'.repeat(16);
  await pool.begin(renewed.sellerNodeId, uncertainRequestId);
  const before = await pool.budget();
  await pool.dispose();
  const withdraw = () =>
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
      channelId: retired.channelId,
    });
  const sends = rig.financial.vm.sends();
  const requested = await withdraw();
  assert.equal(requested?.settlement, null);
  assert.equal(rig.financial.vm.sends(), sends + 1);
  const resumed = await withdraw();
  assert.equal(resumed?.settlement, null);
  assert.equal(rig.financial.vm.sends(), sends + 1);
  rig.grace();
  await withdraw();
  const done = await withdraw();
  assert.equal(done?.settlement?.chargedAtomic, '0');
  assert.equal(done?.settlement?.refundedAtomic, '1000');
  const journal = await rig.read();
  const archived = journal.history.find(
    (entry: { channelId?: string }) => entry.channelId === retired.channelId,
  );
  assert.equal(archived.retired, true);
  assert.equal(archived.state, SESSION_STATES.CLOSED);
  assert.equal(
    (await inspectBatchSession(rig.options.paths))?.snapshot.state,
    SESSION_STATES.OPEN,
  );
  pool = await openBatchBuyerPool(poolOptions);
  t.after(pool.dispose);
  const after = await pool.budget();
  assert.equal(
    BigInt(before.committedAtomic) - BigInt(after.committedAtomic),
    40n,
  );
  const rows = await pool.list();
  assert.equal(rows[0]?.requestId, uncertainRequestId);
  assert.equal(rows[0]?.uncertain, true);
  await pool.dispose();
  const poolPaths = batchPoolPathsIn({ GYBLOS_HOME: rig.financial.root });
  const catalog = JSON.parse(await readFile(poolPaths.state, 'utf8'));
  catalog.entries[0].priorSpentAtomic = '40';
  await writeFile(poolPaths.state, JSON.stringify(catalog));
  const reconciled = await withdraw();
  assert.equal(reconciled?.settlement?.chargedAtomic, '0');
  pool = await openBatchBuyerPool(poolOptions);
  assert.equal((await pool.list())[0]?.priorSpentAtomic, undefined);
});

void test('a seller close of a retired generation is accepted without another buyer transaction', async (t) => {
  const rig = await batchRecoveryRig(t);
  const home = { GYBLOS_HOME: rig.financial.root };
  const usedBuyer = await createBatchBuyer(rig.financial.buyerOptions);
  const usedSeller = await createBatchSeller(rig.financial.sellerOptions);
  const request = {
    requestId: 'ab'.repeat(16),
    requestDigest: 'cd'.repeat(32),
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
  const closingSeller = await createBatchSeller(rig.financial.sellerOptions);
  let settled;
  try {
    settled = await closingSeller.close();
  } finally {
    await closingSeller.dispose();
  }
  assert.equal(settled.chargedAtomic, '40');
  const sends = rig.financial.vm.sends();
  const result = await withdrawBuyerChannel({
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
  });
  assert.equal(result?.settlement?.chargedAtomic, '40');
  assert.equal(result?.settlement?.refundedAtomic, '960');
  assert.equal(rig.financial.vm.sends(), sends);
  const journal = await rig.read();
  const archived = journal.history.find(
    (entry: { channelId?: string }) => entry.channelId === retired.channelId,
  );
  assert.equal(archived.retired, true);
  assert.equal(archived.state, SESSION_STATES.CLOSED);
  assert.equal(archived.settlement.transaction, settled.transaction);
});

void test('unfiltered recovery returns one row for a retired generation and one for its replacement', async (t) => {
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
  const sends = rig.financial.vm.sends();
  const results = await recoverBatchPool({
    ...rig.options,
    paths: batchPoolPathsIn({ GYBLOS_HOME: rig.financial.root }),
  });
  assert.deepEqual(
    results.map((result) => result.channelId).sort(),
    [retired.channelId, current.channelId].sort(),
  );
  assert.equal(rig.financial.vm.sends(), sends + 2);
});

void test('a standalone journal is not published as a catalog by a retired credit', async (t) => {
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
  await assert.rejects(readFile(poolPaths.state), { code: 'ENOENT' });
  const withdraw = () => recoverBatchPool({ ...rig.options, paths: poolPaths });
  await withdraw();
  rig.grace();
  await withdraw();
  const done = await withdraw();
  assert.equal(
    done.find((result) => result.channelId === retired.channelId)?.settlement
      ?.chargedAtomic,
    '0',
  );
  await assert.rejects(readFile(poolPaths.state), { code: 'ENOENT' });
  assert.deepEqual(
    await inspectBatchPool(poolPaths, { includeLegacy: false }),
    [],
  );
});
