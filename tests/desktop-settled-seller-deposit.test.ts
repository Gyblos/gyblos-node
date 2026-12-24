import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { checkDesktopPool } from '@gyblos/buyer/session-requirements';
import { NO_SPENDING_CAP_ATOMIC } from '@gyblos/config/batch-session';
import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { switchingCredit } from '@gyblos/node/buyer-funding';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { BUYER_POOL_REFUSAL } from '@gyblos/node/constants';
import {
  BATCH_RENEWAL_STATE,
  createBatchBuyer,
  createBatchSeller,
  inspectBatchPool,
  openBatchBuyerPool,
  poolSellerDeposit,
  renewBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import {
  PAYMENT_SESSION,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';
import { observedSettlement } from './support/settlement-observation';

type Fixture = Awaited<ReturnType<typeof multisellerLoopback>>;
type Manager = ReturnType<typeof createBuyerSessionPool>;

const DEPOSIT = '10000';

async function poolAllowsSellerDeposit(
  ...args: Parameters<typeof poolSellerDeposit>
) {
  return (await poolSellerDeposit(...args)).allowed;
}

async function paidPool(t: TestContext, total: string | null) {
  const fixture = await multisellerLoopback(total);
  const manager = createBuyerSessionPool(fixture.options);
  t.after(async () => {
    await manager.close();
    await fixture.close();
  });
  return { fixture, manager };
}

async function pay(
  signal: AbortSignal,
  manager: Manager,
  fixture: Fixture,
  index: 0 | 1,
) {
  const offer = fixture.offers[index]!;
  await manager.execute(await offer.quote(1), offer.input, signal);
}

async function settledA(t: TestContext, total: string | null) {
  const { fixture, manager } = await paidPool(t, total);
  await pay(t.signal, manager, fixture, 0);
  fixture.a.time(fixture.a.terms.expiresAt);
  await fixture.a.seller().close();
  await checkDesktopPool(manager, () => false);
  return { fixture, manager };
}

async function assertArchivedA(fixture: Fixture) {
  const row = (await inspectBatchPool(fixture.paths)).find(
    (entry) => entry.terms.sellerNodeId === fixture.a.terms.sellerNodeId,
  );
  assert.equal(row?.legacy, false);
  assert.equal(row?.stored?.archivedProof, true);
}

async function markUncertain(fixture: Fixture, sellerNodeId: string) {
  const pool = await openBatchBuyerPool({
    paths: fixture.paths,
    now: fixture.a.now,
    backend: async () => assert.fail('unexpected backend'),
  });
  try {
    await pool.begin(sellerNodeId, 'ab'.repeat(PAYMENT_SESSION.requestIdBytes));
  } finally {
    await pool.dispose();
  }
}

async function fullHistoryA(t: TestContext) {
  const { fixture, manager } = await settledA(t, null);
  await assertArchivedA(fixture);
  await manager.close();
  const { sellerNodeId } = fixture.a.terms;
  const observe = async (channelId: string) => {
    const found = await fixture.a.sellerOptions.observe(channelId);
    return found?.channelId === channelId ? found : undefined;
  };
  await fixture.a.seller().dispose();
  let settledId = (await inspectBatchPool(fixture.paths)).find(
    (entry) => entry.terms.sellerNodeId === sellerNodeId,
  )!.stored!.snapshot.channelId;
  let terms = fixture.a.terms;
  for (let index = 0; index < BATCH_RENEWAL_STATE.maxHistory; index++) {
    terms = { ...terms, expiresAt: terms.expiresAt + 1 };
    await renewBatchSession({
      paths: fixture.a.sellerOptions.paths,
      expectedChannelId: settledId,
      terms,
      now: fixture.a.now,
      observe,
    });
    const pool = await fixture.options.pool();
    try {
      await pool.renew(sellerNodeId, settledId, terms, false);
    } finally {
      await pool.dispose();
    }
    const buyer = await createBatchBuyer({
      ...fixture.a.buyerOptions,
      terms,
      paths: batchPoolChannelPaths(fixture.paths, sellerNodeId),
    });
    const seller = await createBatchSeller({
      ...fixture.a.sellerOptions,
      terms,
      observe,
    });
    try {
      await seller.open(await buyer.open());
      settledId = (await seller.close()).channelId;
      await buyer.reconcile(observe);
    } finally {
      await buyer.dispose();
      await seller.dispose();
    }
    const host = createBuyerSessionPool(fixture.options);
    try {
      await checkDesktopPool(host, () => false);
    } finally {
      await host.close();
    }
  }
  const host = createBuyerSessionPool(fixture.options);
  t.after(() => host.close());
  return { fixture, host };
}

void test('a seller whose settled channel closed may take a new deposit when no cap is set', async (t) => {
  const { fixture } = await settledA(t, null);
  await assertArchivedA(fixture);
  assert.equal(
    await poolAllowsSellerDeposit(
      fixture.paths,
      fixture.a.terms.sellerNodeId,
      undefined,
      DEPOSIT,
    ),
    true,
  );
});

void test('a seller whose settled channel closed may take a new deposit that the capped pool covers', async (t) => {
  const { fixture } = await settledA(t, '15000');
  await assertArchivedA(fixture);
  assert.equal(
    await poolAllowsSellerDeposit(
      fixture.paths,
      fixture.a.terms.sellerNodeId,
      '15000',
      DEPOSIT,
    ),
    true,
  );
});

void test('a settled seller is refused a new deposit that the spending cap does not cover', async (t) => {
  const { fixture } = await settledA(t, '15000');
  await assertArchivedA(fixture);
  assert.equal(
    await poolAllowsSellerDeposit(
      fixture.paths,
      fixture.a.terms.sellerNodeId,
      '5000',
      DEPOSIT,
    ),
    false,
  );
});

void test('a seller whose channel is still open is refused a second deposit', async (t) => {
  const { fixture, manager } = await paidPool(t, null);
  await pay(t.signal, manager, fixture, 0);
  assert.equal(
    await poolAllowsSellerDeposit(
      fixture.paths,
      fixture.a.terms.sellerNodeId,
      undefined,
      DEPOSIT,
    ),
    false,
  );
});

void test('a settled seller whose settlement is short of its spend is refused a new deposit', async (t) => {
  const { fixture, manager } = await paidPool(t, null);
  await pay(t.signal, manager, fixture, 0);
  fixture.a.sellerOptions.observe = async (channelId: string) =>
    observedSettlement(fixture.a.sellerOptions.paths, {
      channelId,
      chargedAtomic: '0',
      refundedAtomic: DEPOSIT,
      transaction: 'syntheticShortSettlement',
    });
  await checkDesktopPool(manager, () => false);
  const row = (await inspectBatchPool(fixture.paths)).find(
    (entry) => entry.terms.sellerNodeId === fixture.a.terms.sellerNodeId,
  );
  assert.equal(row?.stored?.settled, true);
  assert.equal(row?.stored?.archivedProof, undefined);
  assert.equal(
    await poolAllowsSellerDeposit(
      fixture.paths,
      fixture.a.terms.sellerNodeId,
      undefined,
      DEPOSIT,
    ),
    false,
  );
});

void test('a settled seller with an uncertain row is refused a new deposit', async (t) => {
  const { fixture, manager } = await settledA(t, null);
  await assertArchivedA(fixture);
  await manager.close();
  await markUncertain(fixture, fixture.a.terms.sellerNodeId);
  assert.equal(
    await poolAllowsSellerDeposit(
      fixture.paths,
      fixture.a.terms.sellerNodeId,
      undefined,
      DEPOSIT,
    ),
    false,
  );
});

void test('a settled seller takes a new deposit while another seller has a payment in doubt, and that deposit still counts', async (t) => {
  const { fixture, manager } = await paidPool(t, null);
  await pay(t.signal, manager, fixture, 0);
  await pay(t.signal, manager, fixture, 1);
  await fixture.a.seller().close();
  await checkDesktopPool(manager, () => false);
  await assertArchivedA(fixture);
  await manager.close();
  await markUncertain(fixture, fixture.b.terms.sellerNodeId);
  const allowed = (total?: string) =>
    poolAllowsSellerDeposit(
      fixture.paths,
      fixture.a.terms.sellerNodeId,
      total,
      DEPOSIT,
    );
  assert.equal(await allowed(), true);
  assert.equal(await allowed(DEPOSIT), false);
});

void test('without a spending cap the desktop precheck allows a new deposit while another seller has a payment in doubt', async (t) => {
  const { fixture, manager } = await paidPool(t, null);
  await pay(t.signal, manager, fixture, 0);
  await pay(t.signal, manager, fixture, 1);
  await fixture.a.seller().close();
  await checkDesktopPool(manager, () => false);
  await assertArchivedA(fixture);
  await manager.close();
  await markUncertain(fixture, fixture.b.terms.sellerNodeId);
  const policy = {
    version: BUYER_API.VERSION,
    policyId: 'fixture',
    network: fixture.a.terms.network,
    payer: fixture.a.terms.buyer,
    mint: fixture.a.terms.mint,
    model: 'qwen',
    maxTokens: 256,
    maxAtomic: '100',
    depositAtomic: DEPOSIT,
    renewalBudgetAtomic: NO_SPENDING_CAP_ATOMIC,
  };
  const seller = {
    owner: fixture.a.terms.owner,
    nodeId: fixture.a.terms.sellerNodeId,
    modelId: policy.model,
    variant: null,
    quantization: null,
    expiresAt: fixture.a.terms.expiresAt,
    contextTokens: 1024,
    inputAtomicPerMtok: '1',
    outputAtomicPerMtok: '2',
  };
  assert.equal(
    await switchingCredit(
      { GYBLOS_HOME: join(fixture.a.root, 'multi') },
      policy,
      seller,
    ),
    null,
  );
});

void test('a settled seller at the channel history limit is refused a new deposit when no cap is set', async (t) => {
  const { fixture, host } = await fullHistoryA(t);
  const row = (await inspectBatchPool(fixture.paths)).find(
    (entry) => entry.terms.sellerNodeId === fixture.a.terms.sellerNodeId,
  );
  assert.equal(row?.stored?.renewalLimitReached, true);
  assert.equal(row?.stored?.archivedProof, true);
  const offer = fixture.offers[0]!;
  await assert.rejects(
    host.execute(await offer.quote(1), offer.input, t.signal),
    { code: SESSION_CODES.LIMIT },
  );
  assert.equal(
    await poolAllowsSellerDeposit(
      fixture.paths,
      fixture.a.terms.sellerNodeId,
      undefined,
      DEPOSIT,
    ),
    false,
  );
});
