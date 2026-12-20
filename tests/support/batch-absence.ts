// Owns an original never-submitted SDK deposit; recovery gets no usable signer or external transport.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import type { TestContext } from 'node:test';

import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import {
  createBatchBuyer,
  inspectBatchSession,
  openBatchBuyerPool,
  recoverBatchPool,
} from '@gyblos/payments-upto/batch-session';
import { OPENING_STATUS } from '@gyblos/protocol/payment-session';

import { batchNativeFinancial } from './batch-native';
import { sessionNativeRpc } from './session-native-rpc';

export const ABSENCE_PREPARATIONS = {
  FULL: 'full',
  LANDED: 'landed',
  UNSIGNED: 'unsigned',
  VOUCHER: 'voucher',
  HINTS_ONLY: 'hints-only',
} as const;
export async function batchAbsenceRig(
  t: TestContext,
  preparation: (typeof ABSENCE_PREPARATIONS)[keyof typeof ABSENCE_PREPARATIONS] = ABSENCE_PREPARATIONS.FULL,
) {
  const now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const financial = await batchNativeFinancial(() => now, {
    buyerNodeId: '12'.repeat(32),
    sellerNodeId: '34'.repeat(32),
  });
  const paths = batchPoolPathsIn({ GYBLOS_HOME: financial.root });
  if (preparation === ABSENCE_PREPARATIONS.FULL) await financial.buyer.open();
  else if (preparation === ABSENCE_PREPARATIONS.LANDED) {
    const payload = await financial.buyer.open();
    await financial.seller().open(payload);
  } else {
    await financial.buyer.dispose();
    const payer = financial.vm.payer;
    let clock = now;
    const interrupted = await createBatchBuyer({
      terms: financial.terms,
      paths: paths.legacy,
      now: () => clock,
      hints: async () => {
        if (preparation === ABSENCE_PREPARATIONS.HINTS_ONLY)
          clock = financial.terms.expiresAt;
        return {
          blockhash: financial.vm.hints().recentBlockhash,
          lastValidBlockHeight: financial.vm.hints().lastValidBlockHeight,
          slot: financial.vm.hints().recentSlot,
        };
      },
      payer: {
        ...payer,
        signTransactions: async (...args) => {
          if (preparation === ABSENCE_PREPARATIONS.UNSIGNED)
            throw new Error('Synthetic stopped signer');
          return payer.signTransactions(...args);
        },
        signMessages: async () => {
          throw new Error('Synthetic stopped voucher');
        },
      },
    });
    await assert.rejects(interrupted.open());
    await interrupted.dispose();
  }
  if (
    preparation === ABSENCE_PREPARATIONS.FULL ||
    preparation === ABSENCE_PREPARATIONS.LANDED
  )
    await financial.buyer.dispose();
  await financial.seller().dispose();
  const local = sessionNativeRpc(financial.vm);
  let signs = 0;
  const options = {
    paths,
    payer: {
      address: financial.vm.payer.address,
      signTransactions: async () => {
        signs++;
        assert.fail('Recovery signing forbidden');
      },
      signMessages: async () => {
        signs++;
        assert.fail('Recovery signing forbidden');
      },
    },
    rpcUrl: 'http://127.0.0.1:9',
    rpc: local.rpc,
    now: () => now,
  };
  return {
    financial,
    local,
    options,
    signs: () => signs,
    recover: () => recoverBatchPool(options),
    read: async () => JSON.parse(await readFile(paths.legacy.state, 'utf8')),
    write: async (value: unknown) =>
      writeFile(paths.legacy.state, JSON.stringify(value)),
    patch(methods: Record<string, unknown>) {
      options.rpc = new Proxy(options.rpc, {
        get: (target, name) =>
          typeof name === 'string' && Object.hasOwn(methods, name)
            ? methods[name]
            : Reflect.get(target, name),
      });
    },
    async budget() {
      const pool = await openBatchBuyerPool({
        paths,
        totalDepositAtomic: '1000',
        now: () => now,
        backend: async () => assert.fail('No replacement backend'),
      });
      try {
        return await pool.budget();
      } finally {
        await pool.dispose();
      }
    },
  };
}

export async function markedLandedRig(t: TestContext) {
  const rig = await batchAbsenceRig(t, ABSENCE_PREPARATIONS.LANDED);
  const vm = rig.financial.vm;
  const marked = await createBatchBuyer({
    terms: rig.financial.terms,
    paths: rig.options.paths.legacy,
    payer: vm.payer,
    now: Date.now,
    hints: async () => ({
      blockhash: vm.hints().recentBlockhash,
      lastValidBlockHeight: vm.hints().lastValidBlockHeight,
      slot: vm.hints().recentSlot,
    }),
    openingStatus: async () => OPENING_STATUS.PRESENT,
  });
  try {
    assert.equal(await marked.openingRecovery!.claim(), true);
  } finally {
    await marked.dispose();
  }
  await rig.financial.restart();
  const journal = await inspectBatchSession(rig.options.paths.legacy);
  assert.ok(journal);
  assert.equal(journal.openingPending, true);
  return rig;
}
