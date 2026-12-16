import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { checkDesktopPool } from '@gyblos/buyer/session-requirements';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  inspectBatchPool,
  openBatchBuyerPool,
  poolAllowsSellerDeposit,
} from '@gyblos/payments-upto/batch-session';
import { PAYMENT_SESSION } from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';

type Fixture = Awaited<ReturnType<typeof multisellerLoopback>>;
type Manager = ReturnType<typeof createBuyerSessionPool>;

const DEPOSIT = '10000';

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
  fixture.a.sellerOptions.observe = async (channelId: string) => ({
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

void test('a settled seller is refused while another seller has a funding request pending', async (t) => {
  const { fixture, manager } = await paidPool(t, null);
  await pay(t.signal, manager, fixture, 0);
  await pay(t.signal, manager, fixture, 1);
  await fixture.a.seller().close();
  await checkDesktopPool(manager, () => false);
  await assertArchivedA(fixture);
  await manager.close();
  await markUncertain(fixture, fixture.b.terms.sellerNodeId);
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
