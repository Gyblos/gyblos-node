import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { getBase58Decoder } from '@solana/kit';

import { createBuyerObservationRpc } from '@gyblos/payments-upto';
import { proveUnsentBatchOpening } from '@gyblos/payments-upto/batch-session';
import { OPENING_STATUS } from '@gyblos/protocol/payment-session';

import { ABSENCE_PREPARATIONS, batchAbsenceRig } from './support/batch-absence';
import {
  channelPaths,
  eligibility,
  OFFLINE_RPC_URL,
  SYNTHETIC_SIGNATURE,
  unsentRig,
  withRpc,
} from './support/unsent-opening';

const RENT_FAILURE = { InsufficientFundsForRent: { account_index: 0 } };
const OTHER_SIGNATURE = getBase58Decoder().decode(new Uint8Array(64).fill(9));

async function landedDeposit(rig: Awaited<ReturnType<typeof unsentRig>>) {
  const journal = JSON.parse(
    await readFile(channelPaths(rig.rig).state, 'utf8'),
  );
  const bytes = Buffer.from(journal.opening.deposit.transaction, 'base64');
  assert.equal(bytes[0], 2);
  bytes.fill(7, 1, 65);
  return {
    slot: BigInt(journal.hints.slot),
    wire: bytes.toString('base64'),
  };
}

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

function answersOver(methods: Record<string, unknown>) {
  return async (_url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body)) as {
      id: string;
      method: string;
    };
    const body = Object.hasOwn(methods, request.method)
      ? { jsonrpc: '2.0', id: request.id, result: methods[request.method] }
      : {
          jsonrpc: '2.0',
          id: request.id,
          error: { code: -32601, message: 'not answered by this test' },
        };
    return new Response(JSON.stringify(body), {
      headers: { 'content-type': 'application/json' },
    });
  };
}

function rpcAnswering(deposit: { slot: bigint; wire: string }, err: unknown) {
  return createBuyerObservationRpc(
    OFFLINE_RPC_URL,
    answersOver({
      getSignaturesForAddress: [
        {
          signature: SYNTHETIC_SIGNATURE,
          slot: Number(deposit.slot),
          err,
          memo: null,
          blockTime: null,
          confirmationStatus: 'finalized',
        },
      ],
      getTransaction: {
        slot: Number(deposit.slot),
        blockTime: null,
        transaction: [deposit.wire, 'base64'],
        meta: { err, preTokenBalances: [], postTokenBalances: [] },
      },
    }),
  );
}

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
