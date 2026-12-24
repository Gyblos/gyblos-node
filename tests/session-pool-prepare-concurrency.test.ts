import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { classifyPaidError } from '@gyblos/buyer/session-errors';
import {
  ExpiredFundedQuoteError,
  type OpeningProgress,
} from '@gyblos/node/batch-buyer';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { CONTROL_LIMITS } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { OPENING_STATUS } from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';
import { poolUnresolved } from './support/pool-unresolved';

type Fixture = Awaited<ReturnType<typeof multisellerLoopback>>;
type Connect = Fixture['options']['endpoint']['connect'];

async function heldPreparation(
  t: { after(run: () => Promise<void>): void },
  confirmMs = 0,
) {
  const f = await multisellerLoopback(null, '10000');
  t.after(f.close);
  const clock = { aheadMs: 0 };
  Object.assign(f.a.buyerOptions, {
    openingStatus: async () => {
      clock.aheadMs = confirmMs;
      confirmMs = 0;
      return OPENING_STATUS.PRESENT;
    },
  });
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  t.after(async () => release());
  let reached = () => {};
  const opening = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const connect: Connect = async (destination, alpn) => {
    if (destination.id().toString() === f.a.terms.sellerNodeId) {
      reached();
      await held;
    }
    return f.options.endpoint.connect(destination, alpn);
  };
  const progress: OpeningProgress[] = [];
  const buyer = createBuyerSessionPool({
    ...f.options,
    now: () => f.options.now() + clock.aheadMs,
    onOpeningProgress: (update) => progress.push(update),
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
  const stop = new AbortController();
  const preparing = buyer.prepare(await f.offers[0]!.quote(1), stop.signal);
  preparing.catch(() => undefined);
  await opening;
  const [row] = await inspectBatchPool(f.paths);
  assert.equal(row?.terms.sellerNodeId, f.a.terms.sellerNodeId);
  assert.notEqual(row?.requestId, null);
  return { f, buyer, preparing, release, signal, stop, progress, clock };
}

void test(
  'a preparation in flight blocks neither the pool nor a question to another seller',
  { timeout: 60_000 },
  async (t) => {
    const { f, buyer, preparing, release, signal } = await heldPreparation(t);
    assert.equal(await poolUnresolved(buyer), false);
    await buyer.execute(
      await f.offers[1]!.quote(2),
      f.offers[1]!.input,
      signal,
    );
    release();
    assert.equal(await preparing, true);
    assert.equal(await poolUnresolved(buyer), false);
    await buyer.execute(
      await f.offers[0]!.quote(3),
      f.offers[0]!.input,
      signal,
    );
    assert.equal(f.prepared(), 2);
  },
);

async function waitingQuestion(
  held: Awaited<ReturnType<typeof heldPreparation>>,
  signal = held.signal,
) {
  const offer = held.f.offers[0]!;
  const quote = await offer.quote(2);
  let settled = false;
  const asked = held.buyer.execute(quote, offer.input, signal);
  void asked
    .finally(() => {
      settled = true;
    })
    .catch(() => undefined);
  await delay(50);
  assert.equal(settled, false);
  assert.deepEqual(
    [...new Set(held.progress.map((update) => update.requestId))],
    [quote.offer.requestId],
  );
  return asked;
}

void test(
  'a question to the seller being prepared waits and is answered on that channel, with no second deposit',
  { timeout: 60_000 },
  async (t) => {
    const held = await heldPreparation(t);
    const { f, buyer, preparing, release } = held;
    const asked = waitingQuestion(held);
    await delay(100);
    release();
    assert.equal(await preparing, true);
    const { approval } = await asked;
    assert.equal(approval.depositAtomic, '10000');
    assert.equal(approval.continuation, undefined);
    assert.equal(f.prepared(), 1);
    assert.equal((await inspectBatchPool(f.paths)).length, 1);
    assert.equal(await poolUnresolved(buyer), false);
  },
);

void test(
  'a question waiting for a preparation that fails opens the only channel itself',
  { timeout: 60_000 },
  async (t) => {
    const held = await heldPreparation(t);
    const { f, buyer, preparing, release, stop } = held;
    const asked = waitingQuestion(held);
    await delay(100);
    stop.abort();
    release();
    await assert.rejects(preparing);
    const { approval } = await asked;
    assert.equal(approval.depositAtomic, '10000');
    assert.equal((await inspectBatchPool(f.paths)).length, 1);
    assert.equal(await poolUnresolved(buyer), false);
  },
);

void test(
  'a cancelled question stops waiting for the preparation, which still opens its channel',
  { timeout: 60_000 },
  async (t) => {
    const held = await heldPreparation(t);
    const cancel = new AbortController();
    const asked = waitingQuestion(held, cancel.signal);
    asked.catch(() => undefined);
    await delay(100);
    cancel.abort();
    await assert.rejects(asked, { name: 'AbortError' });
    held.release();
    assert.equal(await held.preparing, true);
    assert.equal(held.f.prepared(), 1);
  },
);

void test(
  'a question whose price expired while its channel opened asks for a new price, not a new channel',
  { timeout: 60_000 },
  async (t) => {
    const held = await heldPreparation(t, CONTROL_LIMITS.quoteLifetimeMs);
    const { f, buyer, preparing, release, clock, signal } = held;
    const asked = waitingQuestion(held);
    asked.catch(() => undefined);
    await delay(100);
    release();
    assert.equal(await preparing, true);
    await assert.rejects(asked, ExpiredFundedQuoteError);
    clock.aheadMs = 0;
    const offer = f.offers[0]!;
    await buyer.execute(await offer.quote(3), offer.input, signal);
    assert.equal(f.prepared(), 1);
  },
);

void test(
  'a question whose price expired waiting for a preparation that fails is reported as never sent',
  { timeout: 60_000 },
  async (t) => {
    const held = await heldPreparation(t);
    const { f, preparing, release, stop, clock } = held;
    const asked = waitingQuestion(held);
    asked.catch(() => undefined);
    await delay(100);
    clock.aheadMs = CONTROL_LIMITS.quoteLifetimeMs;
    stop.abort();
    release();
    await assert.rejects(preparing);
    await assert.rejects(asked, (error) => {
      const view = classifyPaidError(error);
      assert.equal(view?.neverSent, true);
      assert.equal(view.code, PAID_EXECUTION_CODES.CANCELLED);
      return true;
    });
    assert.equal((await inspectBatchPool(f.paths)).length, 1);
  },
);

void test(
  'closing the pool stops a preparation in flight and its waiting question instead of waiting for them',
  { timeout: 10_000 },
  async (t) => {
    const held = await heldPreparation(t);
    const { buyer, preparing, release } = held;
    const asked = waitingQuestion(held);
    asked.catch(() => undefined);
    await delay(100);
    const closing = buyer.close();
    await assert.rejects(preparing);
    await assert.rejects(asked);
    release();
    await closing;
  },
);
