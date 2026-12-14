import assert from 'node:assert/strict';
import { test } from 'node:test';

import { getBase58Decoder } from '@solana/kit';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { reconcileOpeningAt } from '@gyblos/buyer/channel-observer';
import {
  batchPoolPathsIn,
  batchSessionPathsIn,
} from '@gyblos/config/home-payments';
import {
  batchSessionObserver,
  createBatchBuyer,
  inspectBatchSession,
  openBatchBuyerPool,
} from '@gyblos/payments-upto/batch-session';
import {
  OPENING_STATUS,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { batchNativeFinancial } from '../support/batch-native';
import { sessionNativeRpc } from '../support/session-native-rpc';

type Rig = Awaited<ReturnType<typeof batchNativeFinancial>>;
type Rpc = Parameters<typeof reconcileOpeningAt>[0]['rpc'];
type Records = Parameters<DiagnosticSink>[0][];

const SYNTHETIC_SIGNATURE = getBase58Decoder().decode(
  new Uint8Array(64).fill(7),
);
const OFFLINE_RPC_URL = 'http://127.0.0.1:9';

async function neverLandedOpening(rig: Rig, now: number) {
  await rig.buyer.dispose();
  const vm = rig.vm;
  const buyer = await createBatchBuyer({
    terms: rig.terms,
    paths: batchSessionPathsIn({ GYBLOS_HOME: rig.root }, 'buyer'),
    payer: vm.payer,
    now: () => now,
    hints: async () => ({
      blockhash: vm.hints().recentBlockhash,
      lastValidBlockHeight: vm.hints().lastValidBlockHeight,
      slot: vm.hints().recentSlot,
    }),
    openingStatus: async () => OPENING_STATUS.UNKNOWN,
  });
  try {
    await buyer.open();
    assert.equal(await buyer.openingRecovery!.claim(), true);
  } finally {
    await buyer.dispose();
  }
  rig.vm.expire();
}

function withRpc(rpc: object, methods: Record<string, unknown>) {
  return new Proxy(rpc, {
    get: (target, name) =>
      typeof name === 'string' && Object.hasOwn(methods, name)
        ? methods[name]
        : Reflect.get(target, name),
  });
}

function eligibility(rig: Rig, now: number, rpc: Rpc, records: Records) {
  return paidChannelEligibility(
    { GYBLOS_HOME: rig.root },
    {
      payer: rig.terms.buyer,
      network: rig.terms.network,
      mint: rig.terms.mint,
      nodeId: rig.terms.sellerNodeId,
      owner: rig.terms.owner,
    },
    () => now,
    (paths, terms, channelId, signal) =>
      batchSessionObserver({
        paths,
        terms,
        rpc,
        rpcUrl: OFFLINE_RPC_URL,
      }).status(channelId, signal),
    new AbortController().signal,
    reconcileOpeningAt({
      rpcUrl: OFFLINE_RPC_URL,
      rpc,
      diagnostics: (record) => records.push(record),
    }),
  );
}

void test('a sent opening that provably never landed resolves as never opened on eligibility, without a send', async (t) => {
  const now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const rig = await batchNativeFinancial(() => now, {
    buyerNodeId: '12'.repeat(32),
    sellerNodeId: '34'.repeat(32),
  });
  t.after(() => rig.seller().dispose());
  await neverLandedOpening(rig, now);
  const local = sessionNativeRpc(rig.vm);
  const env = { GYBLOS_HOME: rig.root };
  const records: Records = [];
  const sends = rig.vm.sends();
  const balance = await rig.vm.balance(rig.terms.buyer);

  const result = await eligibility(rig, now, local.rpc, records);

  assert.equal(result.blocker, null);
  assert.equal(rig.vm.sends(), sends);
  assert.equal(await rig.vm.balance(rig.terms.buyer), balance);
  const stored = await inspectBatchSession(batchSessionPathsIn(env, 'buyer'));
  assert.equal(Reflect.get(stored!, 'notCreated'), true);
  const pool = await openBatchBuyerPool({
    paths: batchPoolPathsIn(env),
    totalDepositAtomic: '1000',
    now: () => now,
    backend: async () => assert.fail('No replacement backend'),
  });
  try {
    assert.deepEqual(await pool.budget(), {
      committedAtomic: '0',
      availableAtomic: '1000',
    });
  } finally {
    await pool.dispose();
  }
  assert.equal(records.length, 1);
  assert.equal(records[0]!.component, 'buyer-channel');
  assert.equal(records[0]!.operation, 'reconcile-opening');
  assert.equal(records[0]!.phase, 'reconcile');
  assert.equal(records[0]!.code, SESSION_CODES.OPENING_ABSENT);
  assert.equal(records[0]!.outcome, 'success');
  const serialized = JSON.stringify(records);
  assert.equal(serialized.includes(rig.terms.buyer), false);
  assert.equal(serialized.includes(rig.terms.sellerNodeId), false);
});

void test('an opening that cannot be proven absent stays blocked: RPC outage and a signature on the channel', async (t) => {
  const now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const rig = await batchNativeFinancial(() => now, {
    buyerNodeId: '12'.repeat(32),
    sellerNodeId: '34'.repeat(32),
  });
  t.after(() => rig.seller().dispose());
  await neverLandedOpening(rig, now);
  const local = sessionNativeRpc(rig.vm);
  const env = { GYBLOS_HOME: rig.root };
  const outage = (method: string) =>
    withRpc(local.rpc, {
      [method]: () => ({
        send: async () => {
          throw new Error('synthetic RPC outage');
        },
      }),
    });
  const signed = withRpc(local.rpc, {
    getSignaturesForAddress: () => ({
      send: async () => [
        {
          signature: SYNTHETIC_SIGNATURE,
          err: null,
          slot: 1n,
          memo: null,
          blockTime: null,
          confirmationStatus: 'finalized',
        },
      ],
    }),
  });
  const records: Records = [];

  for (const rpc of [
    outage('getSignaturesForAddress'),
    outage('getAccountInfo'),
    signed,
  ] as Rpc[]) {
    const result = await eligibility(rig, now, rpc, records);
    assert.equal(result.blocker, SESSION_CODES.STATUS_UNKNOWN);
    const stored = await inspectBatchSession(batchSessionPathsIn(env, 'buyer'));
    assert.equal(Reflect.get(stored!, 'notCreated'), undefined);
    assert.equal(stored!.openingPending, true);
  }
  assert.equal(records.length, 2);
  for (const record of records) {
    assert.equal(record.phase, 'reconcile');
    assert.equal(record.outcome, 'failure');
  }
  assert.equal(JSON.stringify(records).includes('synthetic RPC outage'), false);
});
