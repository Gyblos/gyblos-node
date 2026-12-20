import assert from 'node:assert/strict';
import { test } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import {
  openBatchBuyerBackend,
  openBatchBuyerPool,
  recoverBatchPool,
  renewBatchSession,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { ABSENCE_PREPARATIONS, batchAbsenceRig } from './support/batch-absence';

type Rig = Awaited<ReturnType<typeof batchAbsenceRig>>;

function nextTerms(rig: Rig) {
  return {
    ...rig.financial.terms,
    expiresAt: rig.financial.terms.expiresAt + 1000,
  };
}

function legacyBackend(rig: Rig) {
  return openBatchBuyerBackend({
    ...rig.options,
    paths: rig.options.paths.legacy,
    payer: { ...rig.financial.vm.payer, ...rig.options.payer },
  });
}

async function replaceInPool(rig: Rig) {
  const next = nextTerms(rig);
  const pool = await openBatchBuyerPool({
    paths: rig.options.paths,
    totalDepositAtomic: next.depositAtomic,
    now: rig.options.now,
    backend: async () => legacyBackend(rig),
  });
  try {
    await pool.resolve(next.sellerNodeId);
    await pool.allocate(next);
  } finally {
    await pool.dispose();
  }
}

function signedRecovery(rig: Rig) {
  return recoverBatchPool({ ...rig.options, payer: rig.financial.vm.payer });
}

function lyingEndpoint(rig: Rig) {
  return {
    getSignaturesForAddress: () => ({ send: async () => [] }),
    getTransaction: () => ({ send: async () => null }),
    getAccountInfo: () => ({
      send: async () => ({
        context: { slot: rig.financial.vm.slot() },
        value: null,
      }),
    }),
    isBlockhashValid: () => ({
      send: async () => ({
        context: { slot: rig.financial.vm.slot() },
        value: false,
      }),
    }),
  };
}

void test('an archived first channel that a lying endpoint proved absent is recovered once the endpoint answers the chain', async (t) => {
  const rig = await batchAbsenceRig(t, ABSENCE_PREPARATIONS.LANDED);
  assert.equal(rig.financial.vm.sends(), 1);
  const honest = rig.options.rpc;
  rig.patch(lyingEndpoint(rig));
  const first = (await rig.read()).channelId;
  rig.financial.vm.expire();
  await rig.recover();
  await replaceInPool(rig);
  assert.equal(rig.financial.vm.sends(), 1);
  rig.options.rpc = honest;
  const results = await signedRecovery(rig);
  const row = results.find((result) => result.channelId === first);
  assert.ok(row, 'the first channel is a recovery target');
  assert.equal(row.failure, null);
  assert.notEqual(row.notCreated, true);
});

void test('an archived first channel that never landed is a no-op: no transaction, no error, no change to the journal', async (t) => {
  const rig = await batchAbsenceRig(t, ABSENCE_PREPARATIONS.VOUCHER);
  rig.financial.vm.expire();
  await rig.recover();
  const first = (await rig.read()).channelId;
  await replaceInPool(rig);
  const before = await rig.read();
  const results = await rig.recover();
  assert.equal(
    results.some((result) => result.channelId === first),
    false,
    'an unnamed archived channel that never existed has no row',
  );
  assert.equal(rig.signs(), 0);
  assert.equal(rig.financial.vm.sends(), 0);
  assert.deepEqual(await rig.read(), before);
  const named = await recoverBatchPool({ ...rig.options, channelId: first });
  const row = named.find((result) => result.channelId === first);
  assert.ok(row, 'the named archived channel is reported');
  assert.equal(row.failure, null);
  assert.equal(row.transaction, null);
  assert.equal(row.settlement, null);
  assert.equal(row.notCreated, true);
});

void test('an archived channel that never existed is not reported when its account read fails and the user did not name it', async (t) => {
  const rig = await batchAbsenceRig(t, ABSENCE_PREPARATIONS.VOUCHER);
  rig.financial.vm.expire();
  await rig.recover();
  const first = (await rig.read()).channelId;
  await replaceInPool(rig);
  const before = await rig.read();
  rig.patch({
    getAccountInfo: () => ({
      send: async () => {
        throw new Error('rate limited');
      },
    }),
  });
  const results = await rig.recover();
  assert.equal(
    results.some((result) => result.channelId === first),
    false,
    'an unnamed read failure on an archived channel that never existed has no row',
  );
  assert.equal(rig.signs(), 0);
  assert.equal(rig.financial.vm.sends(), 0);
  assert.deepEqual(await rig.read(), before);
});

void test('an archived channel that never existed reports its failed account read when the user named it', async (t) => {
  const rig = await batchAbsenceRig(t, ABSENCE_PREPARATIONS.VOUCHER);
  rig.financial.vm.expire();
  await rig.recover();
  const first = (await rig.read()).channelId;
  await replaceInPool(rig);
  rig.patch({
    getAccountInfo: () => ({
      send: async () => {
        throw new Error('rate limited');
      },
    }),
  });
  const results = await recoverBatchPool({ ...rig.options, channelId: first });
  const row = results.find((result) => result.channelId === first);
  assert.ok(row, 'the named archived channel is reported');
  assert.notEqual(row.failure, null);
  assert.equal(rig.financial.vm.sends(), 0);
});

void test('an archived first channel whose account exists but does not match the stored opening is refused without a write', async (t) => {
  const rig = await batchAbsenceRig(t, ABSENCE_PREPARATIONS.LANDED);
  const honest = rig.options.rpc;
  rig.patch(lyingEndpoint(rig));
  const first = (await rig.read()).channelId;
  rig.financial.vm.expire();
  await rig.recover();
  await replaceInPool(rig);
  rig.options.rpc = honest;
  rig.patch({
    getAccountInfo: () => ({
      send: async () => ({
        context: { slot: rig.financial.vm.slot() },
        value: {
          data: ['AAAA', 'base64'],
          executable: false,
          lamports: 1n,
          owner: rig.financial.vm.payer.address,
          rentEpoch: 0n,
          space: 3n,
        },
      }),
    }),
  });
  const before = await rig.read();
  const results = await rig.recover();
  const row = results.find((result) => result.channelId === first);
  assert.ok(row, 'the first channel is a recovery target');
  assert.equal(row.failure, SESSION_CODES.UNVERIFIED);
  assert.equal(row.transaction, null);
  assert.deepEqual(await rig.read(), before);
  assert.equal(rig.financial.vm.sends(), 1);
});

void test('a conversion persisted before a crash is finished by the next run, and the refund is credited once', async (t) => {
  const rig = await batchAbsenceRig(t, ABSENCE_PREPARATIONS.LANDED);
  const honest = rig.options.rpc;
  rig.patch(lyingEndpoint(rig));
  const first = (await rig.read()).channelId;
  rig.financial.vm.expire();
  await rig.recover();
  await replaceInPool(rig);
  rig.options.rpc = honest;
  rig.patch({
    sendTransaction: () => ({
      send: async () => {
        throw new Error(
          'Synthetic crash before the withdrawal reaches the chain',
        );
      },
    }),
  });
  await signedRecovery(rig);
  const crashed = await rig.read();
  const generation = crashed.history.find(
    (entry: { channelId: string }) => entry.channelId === first,
  );
  assert.equal(generation.retired, true);
  assert.equal(generation.pending['gyblos:opening:absent'], undefined);
  assert.equal(rig.financial.vm.sends(), 1);
  rig.options.rpc = honest;
  const results = await signedRecovery(rig);
  const row = results.find((result) => result.channelId === first);
  assert.ok(row, 'the first channel is a recovery target');
  assert.equal(row.failure, null);
  assert.equal(rig.financial.vm.sends(), 2);
  await rig.recover();
  assert.equal(rig.financial.vm.sends(), 2);
});

void test('an archived first channel that the seller already closed is recovered with its refund credited once', async (t) => {
  const rig = await batchAbsenceRig(t, ABSENCE_PREPARATIONS.LANDED);
  await rig.financial.restart();
  await rig.financial.seller().close();
  assert.equal(rig.financial.vm.sends(), 2);
  const honest = rig.options.rpc;
  rig.patch(lyingEndpoint(rig));
  const first = (await rig.read()).channelId;
  rig.financial.vm.expire();
  await rig.recover();
  await replaceInPool(rig);
  rig.options.rpc = honest;
  const results = await rig.recover();
  const row = results.find((result) => result.channelId === first);
  assert.ok(row, 'the first channel is a recovery target');
  assert.equal(row.failure, null);
  assert.notEqual(row.settlement, null);
  assert.equal(rig.financial.vm.sends(), 2);
  await rig.recover();
  assert.equal(rig.financial.vm.sends(), 2);
});

void test('after an archived first channel is recovered and settled, a same-seller renewal from a signed current channel is refused, another seller stays open, and the current channel answers while its deposit lasts', async (t) => {
  const rig = await batchAbsenceRig(t, ABSENCE_PREPARATIONS.LANDED);
  await rig.financial.restart();
  await rig.financial.seller().close();
  const honest = rig.options.rpc;
  rig.patch(lyingEndpoint(rig));
  const first = (await rig.read()).channelId;
  rig.financial.vm.expire();
  await rig.recover();
  await replaceInPool(rig);
  rig.options.rpc = honest;
  const results = await signedRecovery(rig);
  const row = results.find((result) => result.channelId === first);
  assert.ok(row, 'the first channel is a recovery target');
  assert.equal(row.failure, null);
  assert.notEqual(row.settlement, null);
  const next = nextTerms(rig);
  const buyer = await openBatchBuyerBackend({
    ...rig.options,
    paths: rig.options.paths.legacy,
    payer: rig.financial.vm.payer,
  }).create(next);
  await buyer.open();
  await buyer.dispose();
  const current = await rig.read();
  await assert.rejects(
    renewBatchSession({
      paths: rig.options.paths.legacy,
      expectedChannelId: current.channelId,
      terms: { ...next, expiresAt: next.expiresAt + 1 },
      now: rig.options.now,
      observe: async () => assert.fail('a refused renewal is not observed'),
      pooled: true,
    }),
    { code: SESSION_CODES.LIMIT },
  );
  assert.deepEqual(await rig.read(), current);
  const route = {
    payer: next.buyer,
    network: next.network,
    mint: next.mint,
    owner: next.owner,
  };
  const eligibility = (nodeId: string, maxAtomic: string) =>
    paidChannelEligibility(
      { GYBLOS_HOME: rig.financial.root },
      { ...route, nodeId, maxAtomic },
      rig.options.now,
      async () => SESSION_STATES.OPEN,
      new AbortController().signal,
    );
  const answer = await eligibility(next.sellerNodeId, '1');
  assert.equal(answer.blocker, null);
  assert.equal(answer.channelRemainingAtomic, next.depositAtomic);
  assert.equal(
    (
      await eligibility(
        next.sellerNodeId,
        String(BigInt(next.depositAtomic) + 1n),
      )
    ).blocker,
    SESSION_CODES.CLOSED,
  );
  const otherSeller = '56'.repeat(32);
  assert.equal((await eligibility(otherSeller, '1')).blocker, null);
});

void test('a named archived absence requires the original network before reading the account', async (t) => {
  const rig = await batchAbsenceRig(t, ABSENCE_PREPARATIONS.VOUCHER);
  rig.financial.vm.expire();
  await rig.recover();
  const first = (await rig.read()).channelId;
  await replaceInPool(rig);
  let accounts = 0;
  rig.patch({
    getGenesisHash: () => ({ send: async () => 'another-network' }),
    getAccountInfo: () => ({
      send: async () => {
        accounts++;
        return { value: null };
      },
    }),
  });
  const results = await recoverBatchPool({ ...rig.options, channelId: first });
  const row = results.find((result) => result.channelId === first);
  assert.ok(row);
  assert.notEqual(row.failure, null);
  assert.notEqual(row.notCreated, true);
  assert.equal(accounts, 0);
  assert.equal(rig.signs(), 0);
});
