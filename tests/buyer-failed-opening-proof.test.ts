import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { getBase58Decoder } from '@solana/kit';

import { proveUnsentBatchOpening } from '@gyblos/payments-upto/batch-session';
import {
  OPENING_STATUS,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';

import { ABSENCE_PREPARATIONS, batchAbsenceRig } from './support/batch-absence';
import {
  channelPaths,
  eligibility,
  landedDeposit,
  OFFLINE_RPC_URL,
  RENT_FAILURE,
  REQUEST_ID,
  rpcAnswering,
  SYNTHETIC_SIGNATURE,
  unsentRig,
  withRpc,
} from './support/unsent-opening';

const OTHER_SIGNATURE = getBase58Decoder().decode(new Uint8Array(64).fill(9));

function chainRpc(
  deposit: { slot: bigint; wire: string },
  index: { signature: string; confirmationStatus: 'confirmed' | 'finalized' },
  meta: Record<string, unknown>,
) {
  return {
    getSignaturesForAddress: () => ({
      send: async () => [
        {
          signature: index.signature,
          slot: deposit.slot,
          err: RENT_FAILURE,
          memo: null,
          blockTime: null,
          confirmationStatus: index.confirmationStatus,
        },
      ],
    }),
    getTransaction: () => ({
      send: async () => ({
        slot: deposit.slot,
        transaction: [deposit.wire, 'base64'],
        meta,
      }),
    }),
  };
}

void test('a deposit that finalized as a failed transaction is proven absent before its blockhash expires', async (t) => {
  const rig = await unsentRig(t, false);
  const deposit = await landedDeposit(rig);
  const failed = withRpc(
    rig.local.rpc,
    chainRpc(
      deposit,
      { signature: SYNTHETIC_SIGNATURE, confirmationStatus: 'finalized' },
      { err: RENT_FAILURE },
    ),
  );
  await eligibility(
    rig.rig,
    1_800_000_000_000,
    failed,
    rig.records,
    rig.release,
  );
  assert.equal(rig.released.length, 1);
});

void test('a deposit whose failure is only confirmed is not yet proven absent', async (t) => {
  const rig = await unsentRig(t, false);
  const deposit = await landedDeposit(rig);
  const failed = withRpc(
    rig.local.rpc,
    chainRpc(
      deposit,
      { signature: SYNTHETIC_SIGNATURE, confirmationStatus: 'confirmed' },
      { err: RENT_FAILURE },
    ),
  );
  await eligibility(
    rig.rig,
    1_800_000_000_000,
    failed,
    rig.records,
    rig.release,
  );
  assert.equal(rig.released.length, 0);
});

void test('an index row that reports a failure is not proof when the transaction itself reports none', async (t) => {
  const rig = await unsentRig(t, false);
  const deposit = await landedDeposit(rig);
  const failed = withRpc(
    rig.local.rpc,
    chainRpc(
      deposit,
      { signature: SYNTHETIC_SIGNATURE, confirmationStatus: 'finalized' },
      { err: null },
    ),
  );
  await eligibility(
    rig.rig,
    1_800_000_000_000,
    failed,
    rig.records,
    rig.release,
  );
  assert.equal(rig.released.length, 0);
});

void test('an index row that reports a failure is not proof when the transaction has no error field', async (t) => {
  const rig = await unsentRig(t, false);
  const deposit = await landedDeposit(rig);
  const failed = withRpc(
    rig.local.rpc,
    chainRpc(
      deposit,
      { signature: SYNTHETIC_SIGNATURE, confirmationStatus: 'finalized' },
      {},
    ),
  );
  await eligibility(
    rig.rig,
    1_800_000_000_000,
    failed,
    rig.records,
    rig.release,
  );
  assert.equal(rig.released.length, 0);
});

void test('a failed row is proof only for the transaction whose signature it names', async (t) => {
  const rig = await unsentRig(t, false);
  const deposit = await landedDeposit(rig);
  const failed = withRpc(
    rig.local.rpc,
    chainRpc(
      deposit,
      { signature: OTHER_SIGNATURE, confirmationStatus: 'finalized' },
      { err: RENT_FAILURE },
    ),
  );
  await eligibility(
    rig.rig,
    1_800_000_000_000,
    failed,
    rig.records,
    rig.release,
  );
  assert.equal(rig.released.length, 0);
});

void test('hints saved before the deposit was built, with no recorded deposit, are not proven absent and do not fail', async (t) => {
  const rig = await batchAbsenceRig(t, ABSENCE_PREPARATIONS.HINTS_ONLY);
  const proven = await proveUnsentBatchOpening(
    {
      pool: rig.options.paths,
      row: {
        terms: rig.financial.terms,
        legacy: true,
        ready: true,
        requestId: null,
        uncertain: false,
        refundedAtomic: '0',
        stored: undefined,
      },
      now: () => 1_800_000_000_000,
      rpcUrl: 'http://127.0.0.1:9',
      rpc: rig.options.rpc,
      flights: new Map(),
      release: async () => assert.fail('nothing is proven'),
    },
    new AbortController().signal,
  );
  assert.equal(proven, false);
});

const OTHER_ACCOUNT_FAILURE = {
  InsufficientFundsForRent: { account_index: 1 },
};

async function storedOpeningProof(rig: Awaited<ReturnType<typeof unsentRig>>) {
  const journal = JSON.parse(
    await readFile(channelPaths(rig.rig).state, 'utf8'),
  );
  const proof = journal.pending['gyblos:opening:absent'];
  assert.equal(typeof proof, 'string');
  return JSON.parse(proof) as { reason: string };
}

void test('a finalized rent failure of the fee payer, read through the real RPC transport, is stored as the fee payer rent proof', async (t) => {
  const rig = await unsentRig(t, false);
  const deposit = await landedDeposit(rig);
  const wire = rpcAnswering(deposit, RENT_FAILURE);
  await eligibility(
    rig.rig,
    1_800_000_000_000,
    withRpc(rig.local.rpc, {
      getSignaturesForAddress: wire.getSignaturesForAddress,
      getTransaction: wire.getTransaction,
    }),
    rig.records,
    rig.release,
  );
  assert.equal(rig.released.length, 1);
  assert.equal(
    (await storedOpeningProof(rig)).reason,
    OPENING_STATUS.FEE_PAYER_RENT,
  );
});

void test('a finalized failure from another account than the fee payer, read through the real RPC transport, is stored as a plain failed proof', async (t) => {
  const rig = await unsentRig(t, false);
  const deposit = await landedDeposit(rig);
  const wire = rpcAnswering(deposit, OTHER_ACCOUNT_FAILURE);
  await eligibility(
    rig.rig,
    1_800_000_000_000,
    withRpc(rig.local.rpc, {
      getSignaturesForAddress: wire.getSignaturesForAddress,
      getTransaction: wire.getTransaction,
    }),
    rig.records,
    rig.release,
  );
  assert.equal(rig.released.length, 1);
  assert.equal((await storedOpeningProof(rig)).reason, 'failed');
});

void test('an expired opening with no request left, whose deposit never landed, is proven absent when its seller is picked again', async (t) => {
  const rig = await unsentRig(t, true);
  const seller = rig.rig.terms.sellerNodeId;
  assert.equal(await rig.held.resolve(seller, REQUEST_ID), true);
  const row = (await rig.held.list()).find(
    (entry) => entry.terms.sellerNodeId === seller,
  );
  assert.equal(row?.requestId, null);
  assert.equal(row?.uncertain, false);
  assert.equal(row?.stored?.openingPending, true);
  const picked = await eligibility(
    rig.rig,
    rig.rig.terms.expiresAt + 1,
    rig.local.rpc,
    rig.records,
    rig.release,
  );
  assert.equal(rig.released.length, 1);
  assert.equal(picked.blocker, null);
});

async function landDeposit(rig: Awaited<ReturnType<typeof unsentRig>>) {
  const journal = JSON.parse(
    await readFile(channelPaths(rig.rig).state, 'utf8'),
  );
  const signed = await rig.rig.vm.signer.signTransaction(
    journal.opening.deposit.transaction,
    rig.rig.vm.feePayer.address,
    rig.rig.vm.network,
  );
  await rig.rig.vm.signer.sendTransaction(signed, rig.rig.vm.network);
}

void test('an expired opening whose deposit landed is not released by the absent-opening proof', async (t) => {
  const rig = await unsentRig(t, false);
  const seller = rig.rig.terms.sellerNodeId;
  await landDeposit(rig);
  assert.equal(await rig.held.resolve(seller, REQUEST_ID), true);
  rig.rig.vm.expire();
  const picked = await eligibility(
    rig.rig,
    rig.rig.terms.expiresAt + 1,
    rig.local.rpc,
    rig.records,
    rig.release,
  );
  assert.equal(rig.released.length, 0);
  assert.equal(picked.blocker, SESSION_CODES.EXPIRED);
});

for (const err of [{}, 'BlockhashNotFound']) {
  void test(`an ambiguous or mismatched injected deposit failure cannot release credit (${JSON.stringify(err)})`, async (t) => {
    const rig = await unsentRig(t, false);
    const deposit = await landedDeposit(rig);
    const rpc = withRpc(
      rig.local.rpc,
      chainRpc(
        deposit,
        { signature: SYNTHETIC_SIGNATURE, confirmationStatus: 'finalized' },
        { err },
      ),
    );
    await eligibility(
      rig.rig,
      1_800_000_000_000,
      rpc,
      rig.records,
      rig.release,
    );
    assert.equal(rig.released.length, 0);
  });
}

for (const variant of [
  'missing pair',
  'secondary',
  'noncanonical wire',
  'encoding',
]) {
  void test(`a failed opening with ${variant} cannot prove absence or release credit`, async (t) => {
    const rig = await unsentRig(t, false);
    const deposit = await landedDeposit(rig);
    const wire = Buffer.from(deposit.wire, 'base64');
    const index = {
      signature: SYNTHETIC_SIGNATURE,
      confirmationStatus: 'finalized' as const,
    };
    if (variant === 'missing pair') {
      Reflect.deleteProperty(index, 'signature');
      wire.fill(0, 1, 65);
    }
    if (variant === 'secondary') {
      wire.copyWithin(65, 1, 65);
      wire.fill(9, 1, 65);
    }
    deposit.wire =
      wire.toString('base64') + (variant === 'noncanonical wire' ? '!' : '');
    const methods = chainRpc(deposit, index, { err: RENT_FAILURE });
    let reads = 0;
    const rpc = withRpc(rig.local.rpc, {
      ...methods,
      getTransaction: () => ({
        send: async () => {
          reads++;
          const found = await methods.getTransaction().send();
          if (variant === 'encoding') found.transaction[1] = 'base58';
          return found;
        },
      }),
    });
    const paths = channelPaths(rig.rig);
    const before = await readFile(paths.state);
    await eligibility(
      rig.rig,
      1_800_000_000_000,
      rpc,
      rig.records,
      rig.release,
    );
    assert.equal(rig.released.length, 0);
    assert.ok((await readFile(paths.state)).equals(before));
    if (variant === 'missing pair') assert.equal(reads, 0);
  });
}

void test('failed opening evidence from another network cannot release the channel', async (t) => {
  const rig = await unsentRig(t, false);
  const deposit = await landedDeposit(rig);
  const rpc = withRpc(rig.local.rpc, {
    ...chainRpc(
      deposit,
      { signature: SYNTHETIC_SIGNATURE, confirmationStatus: 'finalized' },
      { err: RENT_FAILURE },
    ),
    getGenesisHash: () => ({ send: async () => 'wrong-network' }),
  });
  await eligibility(rig.rig, 1_800_000_000_000, rpc, rig.records, rig.release);
  assert.equal(rig.released.length, 0);
});
