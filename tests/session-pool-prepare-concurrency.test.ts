import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-paid-error';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';

import { multisellerLoopback } from './support/multiseller-session';

type Fixture = Awaited<ReturnType<typeof multisellerLoopback>>;
type Connect = Fixture['options']['endpoint']['connect'];

async function heldPreparation(t: { after(run: () => Promise<void>): void }) {
  const f = await multisellerLoopback(null, '10000');
  t.after(f.close);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  t.after(async () => release());
  const connect: Connect = async (destination, alpn) => {
    if (destination.id().toString() === f.a.terms.sellerNodeId) await held;
    return f.options.endpoint.connect(destination, alpn);
  };
  const buyer = createBuyerSessionPool({
    ...f.options,
    policy: {
      depositAtomic: '10000',
      renewalBudgetAtomic: '20000',
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      lifetimeMs: 3600000,
      withdrawDelaySeconds: 900,
    },
    endpoint: { id: f.options.endpoint.id, connect },
  });
  t.after(buyer.close);
  const signal = new AbortController().signal;
  const preparing = buyer.prepare(await f.offers[0]!.quote(1), signal);
  preparing.catch(() => undefined);
  for (let tries = 0; tries < 500; tries++) {
    const row = (await inspectBatchPool(f.paths)).find(
      (entry) => entry.terms.sellerNodeId === f.a.terms.sellerNodeId,
    );
    if (row?.requestId) break;
    await delay(10);
  }
  return { f, buyer, preparing, release, signal };
}

void test('a preparation in flight blocks neither the pool nor a question to another seller', async (t) => {
  const { f, buyer, preparing, release, signal } = await heldPreparation(t);
  assert.equal(await buyer.unresolved(), false);
  await buyer.execute(await f.offers[1]!.quote(2), f.offers[1]!.input, signal);
  release();
  assert.equal(await preparing, true);
  assert.equal(await buyer.unresolved(), false);
  await buyer.execute(await f.offers[0]!.quote(3), f.offers[0]!.input, signal);
  assert.equal(f.prepared(), 2);
});

void test('a question to the seller being prepared is told to wait, with no second deposit', async (t) => {
  const { f, buyer, preparing, release, signal } = await heldPreparation(t);
  await assert.rejects(
    buyer.execute(await f.offers[0]!.quote(2), f.offers[0]!.input, signal),
    (error) => error instanceof UnsentSellerBusyError && error.waitable,
  );
  release();
  assert.equal(await preparing, true);
  assert.equal(f.prepared(), 1);
});

void test('closing the pool stops a preparation in flight instead of waiting for it', async (t) => {
  const { buyer, preparing, release } = await heldPreparation(t);
  const closed = await Promise.race([
    buyer.close().then(() => 'closed'),
    delay(2000).then(() => 'waiting'),
  ]);
  release();
  await preparing.catch(() => undefined);
  assert.equal(closed, 'closed');
});
