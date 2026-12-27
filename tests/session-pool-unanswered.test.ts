import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { BUYER_SELLER_PROOF_DIAGNOSTICS } from '@gyblos/node/constants';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
} from '@gyblos/protocol/payment-session';
import type {
  DiagnosticRecord,
  DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import { multisellerLoopback } from './support/multiseller-session';
import { poolUnresolved } from './support/pool-unresolved';
import { observedSettlement } from './support/settlement-observation';

const WAIT_MS = 30_000;

function bounded<T>(promise: Promise<T>) {
  return Promise.race([
    promise,
    new Promise<'no answer'>((resolve) =>
      setTimeout(() => resolve('no answer'), WAIT_MS).unref(),
    ),
  ]);
}

async function setup(t: TestContext, diagnostics?: DiagnosticSink) {
  const fixture = await multisellerLoopback();
  const buyer = createBuyerSessionPool({ ...fixture.options, diagnostics });
  const stuck: Array<() => Promise<unknown>> = [];
  t.after(async () => {
    await Promise.allSettled(stuck.splice(0).map((resume) => resume()));
    await buyer.close();
    await fixture.close();
  });
  return { fixture, buyer, stuck };
}

type Rig = Awaited<ReturnType<typeof setup>>;

async function hangThirdRequest(t: TestContext, rig: Rig) {
  const { fixture, buyer, stuck } = rig;
  const offer = fixture.offers[0]!;
  const ready = new AbortController().signal;
  for (const index of [1, 2])
    await buyer.execute(await offer.quote(index), offer.input, ready);
  const seller = fixture.a.seller();
  const finish = seller.finish.bind(seller);
  const cut = new AbortController();
  let hang = true;
  let cutCharge: string | undefined;
  t.mock.method(seller, 'finish', (requestId: string, charged: string) =>
    hang
      ? new Promise<Awaited<ReturnType<typeof finish>>>((resolve) => {
          stuck.push(() => {
            const done = finish(requestId, cutCharge ?? charged);
            resolve(done);
            return done;
          });
          cut.abort();
        })
      : finish(requestId, charged),
  );
  const quote = await offer.quote(3);
  const signal = AbortSignal.any([cut.signal, AbortSignal.timeout(WAIT_MS)]);
  await assert.rejects(buyer.execute(quote, offer.input, signal));
  assert.equal(stuck.length, 1);
  return {
    seller,
    release: async (charged?: string) => {
      hang = false;
      cutCharge = charged;
      await Promise.allSettled(stuck.splice(0).map((resume) => resume()));
    },
  };
}

async function onlyItsSellerWaits(
  { fixture, buyer }: Rig,
  code: (typeof SESSION_CODES)[keyof typeof SESSION_CODES],
) {
  const [same, other] = fixture.offers;
  await assert.rejects(
    buyer.execute(
      await same!.quote(4),
      same!.input,
      AbortSignal.timeout(WAIT_MS),
    ),
    { code },
  );
  await buyer.execute(
    await other!.quote(5),
    other!.input,
    AbortSignal.timeout(WAIT_MS),
  );
  assert.equal(other!.generations(), 1);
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
  assert.equal(await bounded(poolUnresolved(rig.buyer)), false);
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

void test('a seller that still holds the cut question is asked to close that channel instead of keeping the buyer waiting', async (t) => {
  const rig = await setup(t);
  const hung = await hangThirdRequest(t, rig);
  const { cumulativeAtomic } = hung.seller.snapshot();
  await hung.release();
  assert.notEqual(hung.seller.snapshot().reservedAtomic, '0');
  assert.equal(await bounded(poolUnresolved(rig.buyer)), false);
  assert.equal(hung.seller.snapshot().state, SESSION_STATES.CLOSED);
  const entry = (await inspectBatchPool(rig.fixture.paths)).find(
    (row) => row.terms.sellerNodeId === rig.fixture.a.terms.sellerNodeId,
  );
  assert.equal(entry?.requestId, null);
  assert.equal(entry.uncertain, false);
  assert.equal(entry.stored?.archivedProof, true);
  assert.equal(entry.stored.snapshot.cumulativeAtomic, cumulativeAtomic);
});

void test('an updated seller drops a cut question it still holds and answers the next one on the same channel', async (t) => {
  const rig = await setup(t);
  const { release, seller } = await hangThirdRequest(t, rig);
  await release('0');
  assert.equal(await bounded(poolUnresolved(rig.buyer)), false);
  const { channelId } = seller.snapshot();
  const same = rig.fixture.offers[0]!;
  const signal = AbortSignal.timeout(WAIT_MS);
  await rig.buyer.execute(await same.quote(4), same.input, signal);
  assert.equal(seller.snapshot().channelId, channelId);
  assert.equal(seller.snapshot().state, SESSION_STATES.OPEN);
});

void test('an earlier seller that refuses two questions in a row as busy because it still holds the cut one closes that channel, and the refused questions count as never sent', async (t) => {
  const rig = await setup(t);
  const hung = await hangThirdRequest(t, rig);
  await hung.release('0');
  assert.equal(hung.seller.snapshot().reservedAtomic, '0');
  assert.equal(await bounded(poolUnresolved(rig.buyer)), false);
  t.mock.method(hung.seller, 'reserve', () => sessionFail(SESSION_CODES.BUSY));
  const signal = AbortSignal.timeout(WAIT_MS);
  const same = rig.fixture.offers[0]!;
  const generated = same.generations();
  for (const index of [4, 5]) {
    assert.equal(hung.seller.snapshot().state, SESSION_STATES.OPEN);
    await assert.rejects(
      rig.buyer.execute(await same.quote(index), same.input, signal),
      (error) => error instanceof UnsentSellerBusyError && error.waitable,
    );
  }
  assert.equal(same.generations(), generated);
  assert.equal(hung.seller.snapshot().state, SESSION_STATES.CLOSED);
  assert.equal(await bounded(poolUnresolved(rig.buyer)), false);
  const [entry] = await inspectBatchPool(rig.fixture.paths);
  assert.equal(entry!.requestId, null);
  assert.equal(entry!.uncertain, false);
});

void test('an unreachable seller keeps only itself blocked with a distinct status and clears once it answers', async (t) => {
  const rig = await setup(t);
  const hung = await hangThirdRequest(t, rig);
  const snapshot = hung.seller.snapshot.bind(hung.seller);
  let answering = false;
  t.mock.method(hung.seller, 'snapshot', () => {
    if (!answering) throw new Error('seller unreachable');
    return snapshot();
  });
  await hung.release();
  assert.equal(await bounded(poolUnresolved(rig.buyer)), true);
  await onlyItsSellerWaits(rig, SESSION_CODES.STATUS_UNKNOWN);
  answering = true;
  assert.equal(await bounded(poolUnresolved(rig.buyer)), false);
});

void test('a question for another seller does not wait for a silent seller in doubt', async (t) => {
  const rig = await setup(t);
  const hung = await hangThirdRequest(t, rig);
  let asked = 0;
  t.mock.method(hung.seller, 'snapshot', () => {
    asked++;
    throw new Error('seller unreachable');
  });
  await hung.release();
  const waiting = rig.buyer.unresolved(rig.fixture.a.terms.sellerNodeId);
  const other = rig.fixture.offers[1]!;
  let settled = false;
  void waiting.then(() => (settled = true));
  await rig.buyer.execute(
    await other.quote(4),
    other.input,
    AbortSignal.timeout(WAIT_MS),
  );
  assert.equal(other.generations(), 1);
  assert.equal(settled, false);
  assert.equal(await bounded(waiting), true);
  assert.ok(asked > 0);
});

void test('an unreachable seller is reported as a seller-proof diagnostic without the reply', async (t) => {
  const records: DiagnosticRecord[] = [];
  const rig = await setup(t, (record) => {
    records.push(record);
  });
  const hung = await hangThirdRequest(t, rig);
  t.mock.method(hung.seller, 'snapshot', () => {
    throw new Error('seller unreachable');
  });
  await hung.release();
  assert.equal(await bounded(poolUnresolved(rig.buyer)), true);
  const reported = records.filter(
    (record) => record.operation === BUYER_SELLER_PROOF_DIAGNOSTICS.operation,
  );
  assert.equal(reported.length > 0, true, 'the failed proof must be reported');
  assert.equal(reported[0]!.code, BUYER_SELLER_PROOF_DIAGNOSTICS.code);
  assert.doesNotMatch(JSON.stringify(reported[0]), /seller unreachable/);
});

void test('a caller with a deadline stops waiting for a seller proof that is still running', async (t) => {
  const rig = await setup(t);
  const hung = await hangThirdRequest(t, rig);
  t.mock.method(hung.seller, 'snapshot', () => {
    throw new Error('seller unreachable');
  });
  const same = rig.fixture.offers[0]!;
  const started = Date.now();
  await assert.rejects(
    rig.buyer.execute(
      await same.quote(4),
      same.input,
      AbortSignal.timeout(1000),
    ),
  );
  assert.ok(
    Date.now() - started < 5000,
    'the caller must not wait for the seller proof',
  );
});

void test('a silent seller does not stop the buyer from observing its chain before it reports the unanswered request', async (t) => {
  const rig = await setup(t);
  const hung = await hangThirdRequest(t, rig);
  const sellerId = rig.fixture.a.terms.sellerNodeId;
  t.mock.method(hung.seller, 'snapshot', () => {
    throw new Error('seller unreachable');
  });
  await hung.release();
  const observed = rig.fixture.observations.get(sellerId) ?? 0;
  assert.equal(await bounded(poolUnresolved(rig.buyer)), true);
  assert.ok(
    (rig.fixture.observations.get(sellerId) ?? 0) > observed,
    'the chain must be observed even when the seller is silent',
  );
});

void test('a seller with a different total keeps the unanswered request and only itself blocked as unverified', async (t) => {
  const rig = await setup(t);
  const hung = await hangThirdRequest(t, rig);
  const snapshot = hung.seller.snapshot.bind(hung.seller);
  t.mock.method(hung.seller, 'snapshot', () => {
    const real = snapshot();
    return {
      ...real,
      cumulativeAtomic: String(BigInt(real.cumulativeAtomic) + 1n),
    };
  });
  await hung.release();
  assert.equal(await bounded(poolUnresolved(rig.buyer)), true);
  await onlyItsSellerWaits(rig, SESSION_CODES.UNVERIFIED);
});

void test('a finalized refund on the chain clears the unanswered request even when the seller stays silent', async (t) => {
  const rig = await setup(t);
  const hung = await hangThirdRequest(t, rig);
  const sellerId = rig.fixture.a.terms.sellerNodeId;
  const entryFor = async () =>
    (await inspectBatchPool(rig.fixture.paths)).find(
      (entry) => entry.terms.sellerNodeId === sellerId,
    )!;
  const pending = (await entryFor()).stored!.snapshot;
  const deposit = BigInt(rig.fixture.a.terms.depositAtomic);
  const charged = BigInt(pending.cumulativeAtomic);
  let attempts = 0;
  t.mock.method(hung.seller, 'snapshot', () => {
    attempts++;
    throw new Error('seller unreachable');
  });
  t.mock.method(rig.fixture.a.sellerOptions, 'observe', async (id: string) =>
    observedSettlement(rig.fixture.a.sellerOptions.paths, {
      channelId: id,
      chargedAtomic: String(charged),
      refundedAtomic: String(deposit - charged),
      transaction: 'synthetic-confirmed-close',
    }),
  );
  await hung.release();
  assert.deepEqual(
    await bounded(rig.buyer.reconcile(AbortSignal.timeout(WAIT_MS))),
    {
      chargedAtomic: String(charged),
      refundedAtomic: String(deposit - charged),
    },
    'the finalized refund must be summarized',
  );
  assert.equal(attempts, BATCH_SESSION_DEFAULTS.sellerProofAttempts);
  assert.equal(await bounded(poolUnresolved(rig.buyer)), false);
  assert.equal((await entryFor()).requestId, null);
});

void test('a seller that reports the channel closed does not release the unanswered request', async (t) => {
  const rig = await setup(t);
  const hung = await hangThirdRequest(t, rig);
  const snapshot = hung.seller.snapshot.bind(hung.seller);
  t.mock.method(hung.seller, 'snapshot', () => ({
    ...snapshot(),
    state: SESSION_STATES.CLOSED,
  }));
  await hung.release();
  assert.equal(await bounded(poolUnresolved(rig.buyer)), true);
  await onlyItsSellerWaits(rig, SESSION_CODES.UNVERIFIED);
});

void test('a seller that answers for another channel does not release the unanswered request', async (t) => {
  const rig = await setup(t);
  const hung = await hangThirdRequest(t, rig);
  const snapshot = hung.seller.snapshot.bind(hung.seller);
  t.mock.method(hung.seller, 'snapshot', () => ({
    ...snapshot(),
    channelId: rig.fixture.a.terms.mint,
  }));
  await hung.release();
  assert.equal(await bounded(poolUnresolved(rig.buyer)), true);
  await onlyItsSellerWaits(rig, SESSION_CODES.STATUS_UNKNOWN);
});

void test('a seller that does not confirm an unanswered request blocks settlement, so the channel is not closed', async (t) => {
  const rig = await setup(t);
  const hung = await hangThirdRequest(t, rig);
  const snapshot = hung.seller.snapshot.bind(hung.seller);
  t.mock.method(hung.seller, 'snapshot', () => {
    const real = snapshot();
    return {
      ...real,
      cumulativeAtomic: String(BigInt(real.cumulativeAtomic) + 1n),
    };
  });
  const seller = rig.fixture.a.seller();
  const close = seller.close.bind(seller);
  let closes = 0;
  t.mock.method(seller, 'close', () => {
    closes++;
    return close();
  });
  await hung.release();
  await assert.rejects(
    bounded(rig.buyer.settle(AbortSignal.timeout(WAIT_MS))),
    { code: SESSION_CODES.UNVERIFIED },
  );
  assert.equal(closes, 0);
});

void test('a diagnostics sink that throws does not change the unreachable-seller outcome', async (t) => {
  const rig = await setup(t, () => {
    throw new Error('diagnostics sink down');
  });
  const hung = await hangThirdRequest(t, rig);
  let attempts = 0;
  t.mock.method(hung.seller, 'snapshot', () => {
    attempts++;
    throw new Error('seller unreachable');
  });
  await hung.release();
  assert.equal(await bounded(poolUnresolved(rig.buyer)), true);
  assert.equal(attempts, BATCH_SESSION_DEFAULTS.sellerProofAttempts);
  await onlyItsSellerWaits(rig, SESSION_CODES.STATUS_UNKNOWN);
});
