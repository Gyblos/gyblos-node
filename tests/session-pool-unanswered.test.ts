import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';

const WAIT_MS = 30_000;

function bounded<T>(promise: Promise<T>) {
  return Promise.race([
    promise,
    new Promise<'no answer'>((resolve) =>
      setTimeout(() => resolve('no answer'), WAIT_MS).unref(),
    ),
  ]);
}

async function setup(t: TestContext) {
  const fixture = await multisellerLoopback();
  const buyer = createBuyerSessionPool(fixture.options);
  const stuck: Array<() => Promise<unknown>> = [];
  t.after(async () => {
    await Promise.allSettled(stuck.splice(0).map((resume) => resume()));
    await buyer.close();
    await fixture.close();
  });
  return { fixture, buyer, stuck };
}

type Rig = Awaited<ReturnType<typeof setup>>;

async function hangThirdRequest(
  t: TestContext,
  { fixture, buyer, stuck }: Rig,
) {
  const offer = fixture.offers[0]!;
  await buyer.execute(
    await offer.quote(1),
    offer.input,
    new AbortController().signal,
  );
  await buyer.execute(
    await offer.quote(2),
    offer.input,
    new AbortController().signal,
  );
  const seller = fixture.a.seller();
  const finish = seller.finish.bind(seller);
  let hang = true;
  t.mock.method(seller, 'finish', (requestId: string, charged: string) =>
    hang
      ? new Promise<Awaited<ReturnType<typeof finish>>>((resolve) => {
          stuck.push(() => {
            const done = finish(requestId, charged);
            resolve(done);
            return done;
          });
        })
      : finish(requestId, charged),
  );
  await assert.rejects(
    buyer.execute(await offer.quote(3), offer.input, AbortSignal.timeout(8000)),
  );
  return {
    seller,
    release: async () => {
      hang = false;
      await Promise.allSettled(stuck.splice(0).map((resume) => resume()));
    },
  };
}

void test('the seller confirms an unanswered request before the pool releases it, and the next request routes to another seller', async (t) => {
  const rig = await setup(t);
  const hung = await hangThirdRequest(t, rig);
  const snapshot = hung.seller.snapshot.bind(hung.seller);
  let confirmations = 0;
  t.mock.method(hung.seller, 'snapshot', () => {
    confirmations++;
    return snapshot();
  });
  await hung.release();
  assert.equal(await bounded(rig.buyer.unresolved()), false);
  assert.ok(confirmations > 0, 'the seller must confirm the outcome first');
  const [entry] = await inspectBatchPool(rig.fixture.paths);
  assert.equal(entry!.requestId, null);
  const other = rig.fixture.offers[1]!;
  await rig.buyer.execute(
    await other.quote(4),
    other.input,
    AbortSignal.timeout(WAIT_MS),
  );
  assert.equal(other.generations(), 1);
});

void test('an unreachable seller keeps the pool blocked with a distinct status and clears once it answers', async (t) => {
  const rig = await setup(t);
  const hung = await hangThirdRequest(t, rig);
  const snapshot = hung.seller.snapshot.bind(hung.seller);
  let answering = false;
  t.mock.method(hung.seller, 'snapshot', () => {
    if (!answering) throw new Error('seller unreachable');
    return snapshot();
  });
  await hung.release();
  assert.equal(await bounded(rig.buyer.unresolved()), true);
  const other = rig.fixture.offers[1]!;
  await assert.rejects(
    rig.buyer.execute(
      await other.quote(4),
      other.input,
      AbortSignal.timeout(WAIT_MS),
    ),
    { code: SESSION_CODES.STATUS_UNKNOWN },
  );
  answering = true;
  assert.equal(await bounded(rig.buyer.unresolved()), false);
  await rig.buyer.execute(
    await other.quote(5),
    other.input,
    AbortSignal.timeout(WAIT_MS),
  );
  assert.equal(other.generations(), 1);
});
