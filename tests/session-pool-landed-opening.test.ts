import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  createBatchBuyer,
  inspectBatchPool,
} from '@gyblos/payments-upto/batch-session';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  OPENING_STATUS,
  SESSION_CODES,
  SESSION_STATES,
  type OpeningStatus,
} from '@gyblos/protocol/payment-session';
import type { SessionBlockBuyer } from '@gyblos/protocol/session-blocks';

import { multisellerLoopback } from './support/multiseller-session';
import { poolUnresolved } from './support/pool-unresolved';

async function openingPool(
  t: TestContext,
  status: (signal: AbortSignal) => OpeningStatus,
) {
  const fixture = await multisellerLoopback(null);
  t.after(fixture.close);
  Object.assign(fixture.a.buyerOptions, {
    openingStatus: async (_store: unknown, signal: AbortSignal) =>
      status(signal),
  });
  const buyer = createBuyerSessionPool(fixture.options);
  t.after(buyer.close);
  const seller = fixture.a.terms.sellerNodeId;
  const row = async () =>
    (await inspectBatchPool(fixture.paths)).find(
      (entry) => entry.terms.sellerNodeId === seller,
    );
  const sent = async () => {
    for (let attempts = 0; ; attempts++) {
      const found = await row();
      if (found?.stored?.openingPending) return found;
      if (attempts >= 500) assert.fail('the deposit was never sent');
      await delay(10);
    }
  };
  return { fixture, buyer, seller, row, sent };
}

void test(
  'a prepared channel is recorded open as soon as its deposit is confirmed',
  { timeout: 60_000 },
  async (t) => {
    const { fixture, buyer, row } = await openingPool(
      t,
      () => OPENING_STATUS.PRESENT,
    );
    const offer = fixture.offers[0]!;
    assert.equal(await buyer.prepare(await offer.quote(1), t.signal), true);
    const opened = await row();
    assert.equal(opened?.stored?.snapshot.state, SESSION_STATES.OPEN);
    assert.equal(opened.stored.openingPending, undefined);
    assert.equal(opened.requestId, null);
    assert.equal(opened.uncertain, false);
    await buyer.execute(await offer.quote(2), offer.input, t.signal);
    assert.equal(fixture.prepared(), 1);
  },
);

void test(
  'a live session whose preparation gave up records the deposit once the chain shows it',
  { timeout: 60_000 },
  async (t) => {
    let shown: OpeningStatus = OPENING_STATUS.UNKNOWN;
    const { fixture, buyer, seller, row, sent } = await openingPool(
      t,
      () => shown,
    );
    const stop = new AbortController();
    const preparing = buyer.prepare(
      await fixture.offers[0]!.quote(1),
      stop.signal,
    );
    preparing.catch(() => undefined);
    await sent();
    stop.abort();
    await assert.rejects(preparing);
    const left = await row();
    assert.equal(left?.requestId, null);
    assert.equal(left.uncertain, false);
    assert.equal(left.stored?.openingPending, true);

    assert.equal(await buyer.checkHeldOpening(seller, t.signal), true);
    assert.deepEqual(await row(), left);
    shown = OPENING_STATUS.PRESENT;
    assert.equal(await buyer.checkHeldOpening(seller, t.signal), true);
    const recorded = await row();
    assert.equal(recorded?.stored?.snapshot.state, SESSION_STATES.OPEN);
    assert.equal(recorded.stored.openingPending, undefined);
    assert.equal(fixture.prepared(), 1);
  },
);

for (const kind of ['preparation', 'question'])
  void test(
    `closing the buyer while a ${kind} opens its channel leaves no request on the row`,
    { timeout: 60_000 },
    async (t) => {
      const { fixture, buyer, row, sent } = await openingPool(
        t,
        () => OPENING_STATUS.UNKNOWN,
      );
      const offer = fixture.offers[0]!;
      const quote = await offer.quote(1);
      const inFlight =
        kind === 'question'
          ? buyer.execute(quote, offer.input, t.signal)
          : buyer.prepare(quote, t.signal);
      inFlight.catch(() => undefined);
      assert.notEqual((await sent()).requestId, null);
      await buyer.close();
      await assert.rejects(inFlight);
      const left = await row();
      assert.equal(left?.requestId, null);
      assert.equal(left.uncertain, false);
      assert.equal(left.stored?.openingPending, true);
    },
  );

for (const kind of ['preparation', 'question'])
  void test(
    `a live session keeps the marker of a deposit whose ${kind} is still in flight`,
    { timeout: 60_000 },
    async (t) => {
      const { fixture, buyer, seller, row, sent } = await openingPool(
        t,
        (signal) =>
          signal === t.signal ? OPENING_STATUS.PRESENT : OPENING_STATUS.UNKNOWN,
      );
      const offer = fixture.offers[0]!;
      const stop = new AbortController();
      const quote = await offer.quote(1);
      const inFlight =
        kind === 'question'
          ? buyer.execute(quote, offer.input, stop.signal)
          : buyer.prepare(quote, stop.signal);
      inFlight.catch(() => undefined);
      const before = await sent();
      assert.notEqual(before.requestId, null);
      assert.equal(await buyer.checkHeldOpening(seller, t.signal), true);
      assert.deepEqual(await row(), before);
      stop.abort();
      await assert.rejects(inFlight);
    },
  );

void test(
  'a question that fails before it is sent reports its own error when its request cannot be freed',
  { timeout: 60_000 },
  async (t) => {
    const { fixture, sent } = await openingPool(
      t,
      () => OPENING_STATUS.UNKNOWN,
    );
    const stop = new AbortController();
    const cleanup = new Error('the row cannot be read');
    const buyer = createBuyerSessionPool({
      ...fixture.options,
      pool: async () => {
        const pool = await fixture.options.pool();
        return {
          ...pool,
          resolve: (...input: Parameters<typeof pool.resolve>) =>
            stop.signal.aborted
              ? Promise.reject(cleanup)
              : pool.resolve(...input),
        };
      },
    });
    t.after(buyer.close);
    const offer = fixture.offers[0]!;
    const asked = buyer.execute(await offer.quote(1), offer.input, stop.signal);
    asked.catch(() => undefined);
    await sent();
    stop.abort();
    await assert.rejects(asked, { code: PAID_EXECUTION_CODES.CANCELLED });
    const { sellerNodeId } = fixture.a.terms;
    assert.throws(() => buyer.checkBeforeExternalExecution(sellerNodeId), {
      code: SESSION_CODES.UNVERIFIED,
    });
    buyer.checkBeforeExternalExecution(fixture.b.terms.sellerNodeId);
  },
);

void test(
  'closing the buyer while a question is being written keeps that question on the row',
  { timeout: 60_000 },
  async (t) => {
    const fixture = await multisellerLoopback(null);
    t.after(fixture.close);
    const closing: Promise<void>[] = [];
    const interrupted = <T>(writing: Promise<T>) => {
      closing.push(buyer.close());
      return writing;
    };
    const buyer = createBuyerSessionPool({
      ...fixture.options,
      pool: async () => {
        const pool = await fixture.options.pool();
        const backend: typeof pool.backend = async (id) => {
          const opened = await pool.backend(id);
          return {
            ...opened,
            create: async (terms) => {
              const channel = await opened.create(terms);
              const written: Partial<SessionBlockBuyer> = {
                ...channel,
                begin: (request) => interrupted(channel.begin(request)),
              };
              const { beginBlocks } = written;
              if (beginBlocks)
                written.beginBlocks = (...request) =>
                  interrupted(beginBlocks(...request));
              return { ...channel, ...written };
            },
          };
        };
        return { ...pool, backend };
      },
    });
    const offer = fixture.offers[0]!;
    const quote = await offer.quote(1);
    await assert.rejects(buyer.execute(quote, offer.input, t.signal));
    assert.equal(closing.length, 1);
    await Promise.all(closing);
    const [left] = await inspectBatchPool(fixture.paths);
    assert.equal(left?.stored?.pending, true);
    assert.equal(left.requestId, quote.offer.requestId);
    assert.deepEqual(fixture.a.calls, ['deposit']);
  },
);

type Opening = Awaited<ReturnType<typeof openingPool>>;

async function killedWithRequest(
  { fixture, seller }: Opening,
  number: number,
  written?: 'claimed' | 'declined' | 'pending',
) {
  const request = {
    requestId: number.toString(16).repeat(32),
    requestDigest: number.toString(16).repeat(64),
    maxAtomic: '10',
  };
  const pool = await fixture.options.pool();
  await pool.begin(seller, request.requestId);
  if (written) {
    const child = await createBatchBuyer({
      ...fixture.a.buyerOptions,
      paths: batchPoolChannelPaths(fixture.paths, seller),
    });
    if (written === 'claimed') await child.openingRecovery?.claim();
    else await child.begin(request);
    if (written === 'declined') {
      await child.releaseDeclined?.(child.snapshot().channelId, request, false);
      assert.equal(await pool.resolve(seller), true);
    }
    await child.dispose();
  }
  return pool;
}

for (const [history, check] of [
  ['prepared', 'question'],
  ['declined', 'question'],
  ['charged', 'question'],
  ['prepared', 'job'],
  ['declined', 'job'],
] as const)
  void test(
    `a buyer killed before sending the next question on a ${history} channel can pay any seller again, freed by the next ${check}`,
    { timeout: 60_000 },
    async (t) => {
      const opening = await openingPool(t, () => OPENING_STATUS.PRESENT);
      const { fixture, buyer, row } = opening;
      const [first, second] = fixture.offers;
      assert.ok(first && second);
      await buyer.prepare(await first.quote(1), t.signal);
      if (history === 'charged')
        await buyer.execute(await first.quote(2), first.input, t.signal);
      await buyer.close();
      if (history === 'declined')
        await (await killedWithRequest(opening, 0xd, 'declined')).dispose();
      const sent = history === 'charged' ? 'claimed' : undefined;
      await (await killedWithRequest(opening, 0xe, sent)).dispose();
      const killed = await row();
      assert.equal(killed?.uncertain, true);

      const restarted = createBuyerSessionPool(fixture.options);
      t.after(restarted.close);
      if (check === 'job') await restarted.returnExpired(t.signal);
      else assert.equal(await poolUnresolved(restarted), false);
      assert.equal((await row())?.requestId, null);
      assert.equal((await row())?.uncertain, false);
      await restarted.execute(await second.quote(4), second.input, t.signal);
      await restarted.execute(await first.quote(5), first.input, t.signal);
      assert.equal(
        (await row())?.stored?.snapshot.channelId,
        killed.stored?.snapshot.channelId,
      );
      assert.equal((await inspectBatchPool(fixture.paths)).length, 2);
    },
  );

void test(
  'a buyer killed before sending the next question on a used channel is freed once its journal shows no such question',
  { timeout: 60_000 },
  async (t) => {
    const opening = await openingPool(t, () => OPENING_STATUS.PRESENT);
    const { fixture, buyer, row } = opening;
    const [first] = fixture.offers;
    assert.ok(first);
    await buyer.prepare(await first.quote(1), t.signal);
    await buyer.execute(await first.quote(2), first.input, t.signal);
    await buyer.close();
    await (await killedWithRequest(opening, 0xe)).dispose();

    const restarted = createBuyerSessionPool(fixture.options);
    t.after(restarted.close);
    await restarted.returnExpired(t.signal);
    assert.equal((await row())?.requestId, 'e'.repeat(32));
    assert.equal((await row())?.uncertain, true);
    assert.equal(await poolUnresolved(restarted), false);
    assert.equal((await row())?.requestId, null);
    assert.equal((await row())?.uncertain, false);
  },
);

void test(
  'a question that arrives while the job frees an unsent request waits for it',
  { timeout: 60_000 },
  async (t) => {
    const opening = await openingPool(t, () => OPENING_STATUS.PRESENT);
    const { fixture, buyer, row } = opening;
    const [first] = fixture.offers;
    assert.ok(first);
    await buyer.prepare(await first.quote(1), t.signal);
    await buyer.close();
    await (await killedWithRequest(opening, 0xe)).dispose();

    let reached = () => {};
    const arrived = new Promise<void>((done) => (reached = done));
    let release = () => {};
    const released = new Promise<void>((done) => (release = done));
    let held = false;
    const restarted = createBuyerSessionPool({
      ...fixture.options,
      pool: async () => {
        const pool = await fixture.options.pool();
        return {
          ...pool,
          resolve: async (...input: Parameters<typeof pool.resolve>) => {
            if (!held) {
              held = true;
              reached();
              await released;
            }
            return pool.resolve(...input);
          },
        };
      },
    });
    t.after(restarted.close);
    const job = restarted.returnExpired(t.signal);
    await arrived;
    const question = poolUnresolved(restarted);
    setTimeout(release, 100);
    assert.equal(await question, false);
    await job;
    assert.equal((await row())?.uncertain, false);
    await restarted.execute(await first.quote(4), first.input, t.signal);
  },
);

void test(
  'a request the channel journal holds stays on the row of a killed buyer',
  { timeout: 60_000 },
  async (t) => {
    const opening = await openingPool(t, () => OPENING_STATUS.PRESENT);
    const { fixture, buyer, seller, row } = opening;
    await buyer.prepare(await fixture.offers[0]!.quote(1), t.signal);
    await buyer.close();
    const pool = await killedWithRequest(opening, 0xe, 'pending');
    t.after(() => pool.dispose());
    assert.equal(await pool.resolve(seller), false);
    assert.equal((await row())?.requestId, 'e'.repeat(32));
    assert.equal((await row())?.uncertain, true);
  },
);

for (const recharged of [0n, 500n])
  void test(
    `a live session reports its opening returned when the close refunds the deposit and ${recharged} more`,
    { timeout: 60_000 },
    async (t) => {
      const { fixture, buyer, sent } = await openingPool(
        t,
        () => OPENING_STATUS.UNKNOWN,
      );
      const offer = fixture.offers[0]!;
      const stopped = new AbortController();
      const preparing = buyer.prepare(await offer.quote(1), stopped.signal);
      await sent();
      await t.waitFor(
        () =>
          assert.equal(
            fixture.a.seller().snapshot().state,
            SESSION_STATES.OPEN,
          ),
        { timeout: 5_000 },
      );
      stopped.abort();
      await assert.rejects(preparing);
      fixture.a.recharge(recharged);
      await fixture.a.seller().close();
      await assert.rejects(
        buyer.execute(
          await offer.quote(2),
          offer.input,
          AbortSignal.timeout(5000),
        ),
        { code: SESSION_CODES.OPENING_RETURNED },
      );
    },
  );
