import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import {
  createBatchBuyer,
  createBatchSeller,
  inspectBatchPool,
  inspectBatchSession,
  openBatchBuyerPool,
  renewBatchSession,
  type BatchPoolOptions,
  type BatchSellerOptions,
} from '@gyblos/payments-upto/batch-session';
import {
  OPENING_STATUS,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

async function returnedPoolJournal() {
  const rig = await sessionRig();
  const observe = async (channelId: string) => {
    const settlement = await rig.sellerOptions.observe(channelId);
    return settlement?.channelId === channelId ? settlement : undefined;
  };
  try {
    await rig.open();
    await rig.serve(1, '40');
    const settlement = await rig.seller().close();
    await rig.buyer.reconcile(observe);
    const gen2 = { ...rig.terms, expiresAt: rig.terms.expiresAt + 1 };
    const renewal = {
      expectedChannelId: settlement.channelId,
      terms: gen2,
      now: rig.now,
      observe,
      totalBudgetAtomic: '2000',
    };
    await rig.dispose();
    await renewBatchSession({ ...renewal, paths: rig.buyerOptions.paths });
    await renewBatchSession({ ...renewal, paths: rig.sellerOptions.paths });
    const buyer = await createBatchBuyer({
      ...rig.buyerOptions,
      terms: gen2,
      openingStatus: async () => OPENING_STATUS.PRESENT,
    });
    const seller = await createBatchSeller({
      ...rig.sellerOptions,
      terms: gen2,
      observe,
    });
    await seller.open(await buyer.open());
    await buyer.openingRecovery?.claim();
    await seller.close();
    await buyer.reconcile(observe);
    await buyer.dispose();
    await seller.dispose();
    return { rig, gen2, observe };
  } finally {
    await rig.dispose();
  }
}
function poolBackend(
  rig: Awaited<ReturnType<typeof sessionRig>>,
  observe: BatchSellerOptions['observe'],
): BatchPoolOptions['backend'] {
  return async (paths) => ({
    inspect: () => inspectBatchSession(paths),
    create: async () => {
      throw new Error('not required');
    },
    observe,
    renew: async (expectedChannelId, terms) =>
      renewBatchSession({
        paths,
        expectedChannelId,
        terms,
        now: rig.now,
        observe,
      }),
  });
}
void test('a migrated channel with charged history rotates within the live limit and keeps its spending as evidence', async () => {
  const { rig, gen2, observe } = await returnedPoolJournal();
  const paths = batchPoolPathsIn({ GYBLOS_HOME: rig.root });
  const pool = await openBatchBuyerPool({
    paths,
    totalDepositAtomic: '2000',
    now: rig.now,
    backend: poolBackend(rig, observe),
  });
  try {
    assert.deepEqual(await pool.budget(), {
      committedAtomic: '1000',
      availableAtomic: '1000',
    });
    assert.equal(await pool.resolve(gen2.sellerNodeId), true);
    assert.deepEqual(await pool.budget(), {
      committedAtomic: '0',
      availableAtomic: '2000',
    });
    const rotated = {
      ...gen2,
      depositAtomic: '1960',
      expiresAt: gen2.expiresAt + 1,
    };
    await assert.rejects(pool.allocate({ ...rotated, depositAtomic: '2001' }), {
      code: SESSION_CODES.LIMIT,
    });
    const allocated = await pool.allocate(rotated);
    assert.equal(allocated.priorSpentAtomic, '40');
    assert.equal(allocated.stored?.priorSpentAtomic, '40');
    assert.equal(allocated.terms.depositAtomic, '1960');
    assert.equal(
      JSON.parse(await readFile(paths.legacy.state, 'utf8')).history.length,
      2,
    );
    assert.deepEqual(await pool.budget(), {
      committedAtomic: '1960',
      availableAtomic: '40',
    });
  } finally {
    await pool.dispose();
  }
});

void test('prior spend survives the catalog write and fails closed on a journal mismatch', async () => {
  const { rig, gen2, observe } = await returnedPoolJournal();
  const paths = batchPoolPathsIn({ GYBLOS_HOME: rig.root });
  const pool = await openBatchBuyerPool({
    paths,
    totalDepositAtomic: '2000',
    now: rig.now,
    backend: poolBackend(rig, observe),
  });
  try {
    await pool.begin(gen2.sellerNodeId, rig.request(9).requestId);
  } finally {
    await pool.dispose();
  }
  const catalog = JSON.parse(await readFile(paths.state, 'utf8'));
  assert.equal(catalog.entries[0].priorSpentAtomic, '40');
  const entries = await inspectBatchPool(paths);
  assert.equal(entries[0]!.priorSpentAtomic, '40');
  catalog.entries[0].priorSpentAtomic = '41';
  await writeFile(paths.state, JSON.stringify(catalog));
  await assert.rejects(inspectBatchPool(paths), {
    code: SESSION_CODES.UNVERIFIED,
  });
});
