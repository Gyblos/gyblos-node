import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { requotedPaidAttempt } from '@gyblos/buyer/paid-attempt';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { ExpiredFundedQuoteError } from '@gyblos/node/batch-buyer';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  createBatchBuyer,
  inspectBatchPool,
} from '@gyblos/payments-upto/batch-session';
import {
  OPENING_STATUS,
  SESSION_CODES,
  SESSION_STATES,
  type OpeningStatus,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';
import { until } from './support/rpc-route';

async function leftOpening(t: TestContext) {
  const fixture = await multisellerLoopback(null);
  t.after(fixture.close);
  let shown: OpeningStatus = OPENING_STATUS.UNKNOWN;
  let checks = 0;
  const [first, second] = fixture.offers;
  assert.ok(first && second);
  const seller = fixture.a.terms.sellerNodeId;
  Object.assign(fixture.a.buyerOptions, {
    openingStatus: async (store: {
      read(): { terms: PaymentSessionTerms };
    }) => {
      if (store.read().terms.sellerNodeId !== seller)
        return OPENING_STATUS.PRESENT;
      checks++;
      return shown;
    },
  });
  const row = async () =>
    (await inspectBatchPool(fixture.paths)).find(
      (entry) => entry.terms.sellerNodeId === seller,
    );
  const closed = createBuyerSessionPool(fixture.options);
  t.after(closed.close);
  const preparing = closed.prepare(await first.quote(1), t.signal);
  preparing.catch(() => undefined);
  await until(async () => (await row())?.stored?.openingPending);
  await until(async () => fixture.a.calls.includes('deposit'));
  await closed.close();
  await assert.rejects(preparing);
  const left = await row();
  assert.equal(left?.stored?.openingPending, true);
  const released: string[] = [];
  const buyer = createBuyerSessionPool({
    ...fixture.options,
    unsentRelease: (id) => async () => {
      released.push(id);
    },
  });
  t.after(buyer.close);
  checks = 0;
  return {
    fixture,
    first,
    second,
    buyer,
    row,
    released,
    channelId: left.stored.snapshot.channelId,
    waiting: () => until(() => checks > 1),
    shows: (status: OpeningStatus) => (shown = status),
  };
}

void test(
  'a question waits for the deposit an earlier buyer left on its way, and other sellers keep answering',
  { timeout: 60_000 },
  async (t) => {
    const f = await leftOpening(t);
    const question = f.buyer.execute(
      await f.first.quote(2),
      f.first.input,
      t.signal,
    );
    await f.waiting();
    const other = await f.buyer.execute(
      await f.second.quote(3),
      f.second.input,
      t.signal,
    );
    assert.equal(other.value.text, 'ok!');
    assert.equal((await f.row())?.stored?.openingPending, true);
    f.shows(OPENING_STATUS.PRESENT);
    assert.equal((await question).value.text, 'ok!');
    const opened = await f.row();
    assert.equal(opened?.stored?.snapshot.channelId, f.channelId);
    assert.equal(opened.stored.openingPending, undefined);
    assert.deepEqual(f.fixture.a.calls, ['deposit']);
    assert.deepEqual(f.released, []);
  },
);

void test(
  'only the first question waits the whole time for a deposit still on its way, and the channel is used when it lands',
  { timeout: 60_000 },
  async (t) => {
    const limitMs = 2_000;
    const { maxOpeningConfirmMs } = BATCH_SESSION_DEFAULTS;
    const waitAtMost = (value: number) =>
      Object.defineProperty(BATCH_SESSION_DEFAULTS, 'maxOpeningConfirmMs', {
        value,
        enumerable: true,
        configurable: true,
      });
    const f = await leftOpening(t);
    waitAtMost(limitMs);
    t.after(() => waitAtMost(maxOpeningConfirmMs));
    const refusedAfter = async (index: number) => {
      const quote = await f.first.quote(index);
      const started = performance.now();
      await assert.rejects(f.buyer.execute(quote, f.first.input, t.signal), {
        code: SESSION_CODES.OPENING_PENDING,
      });
      return performance.now() - started;
    };
    assert.ok((await refusedAfter(2)) >= limitMs);
    for (const index of [3, 4])
      assert.ok((await refusedAfter(index)) < limitMs / 2);
    f.shows(OPENING_STATUS.PRESENT);
    const answer = await f.buyer.execute(
      await f.first.quote(5),
      f.first.input,
      t.signal,
    );
    assert.equal(answer.value.text, 'ok!');
    assert.equal((await f.row())?.stored?.snapshot.channelId, f.channelId);
    assert.deepEqual(f.fixture.a.calls, ['deposit']);
  },
);

void test(
  'a question whose quote expires during that wait frees its key amount and is asked again with a new quote',
  { timeout: 60_000 },
  async (t) => {
    const f = await leftOpening(t);
    const expired = await f.first.quote(2);
    let requotes = 0;
    const question = requotedPaidAttempt(
      ({ quote }) => f.buyer.execute(quote, f.first.input, t.signal),
      { nodeId: expired.offer.nodeId, quote: expired },
      async (winner) => {
        requotes++;
        assert.deepEqual(f.released, [expired.offer.requestId]);
        return { ...winner, quote: await f.first.quote(3) };
      },
    );
    await f.waiting();
    f.fixture.a.time(expired.offer.expiresAt + 1);
    f.shows(OPENING_STATUS.PRESENT);
    assert.equal((await question).value.text, 'ok!');
    assert.equal(requotes, 1);
    assert.deepEqual(f.fixture.a.calls, ['deposit']);
  },
);

void test(
  'a question that gives up waiting for an earlier deposit frees its key amount and leaves no request',
  { timeout: 60_000 },
  async (t) => {
    const f = await leftOpening(t);
    const quote = await f.first.quote(2);
    const question = f.buyer.execute(quote, f.first.input, t.signal);
    await f.waiting();
    f.shows(OPENING_STATUS.ABSENT);
    await assert.rejects(question, (error: unknown) => {
      assert.ok(!(error instanceof ExpiredFundedQuoteError));
      assert.ok(error instanceof Error && 'code' in error);
      assert.equal(error.code, SESSION_CODES.OPENING_ABSENT);
      return true;
    });
    assert.deepEqual(f.released, [quote.offer.requestId]);
    assert.equal((await f.row())?.requestId ?? null, null);
  },
);

void test(
  'picking a seller whose deposit is on its way waits for it and opens nothing else',
  { timeout: 60_000 },
  async (t) => {
    const f = await leftOpening(t);
    const preparing = f.buyer.prepare(await f.first.quote(2), t.signal);
    await f.waiting();
    f.shows(OPENING_STATUS.PRESENT);
    assert.equal(await preparing, false);
    const opened = await f.row();
    assert.equal(opened?.stored?.snapshot.state, SESSION_STATES.OPEN);
    assert.equal(opened.stored.openingPending, undefined);
    assert.equal(opened.stored.snapshot.channelId, f.channelId);
    assert.deepEqual(f.fixture.a.calls, ['deposit']);
  },
);

void test(
  'picking a seller does not wait for the deposit of a channel that already expired',
  { timeout: 60_000 },
  async (t) => {
    const f = await leftOpening(t);
    f.fixture.a.time(f.fixture.a.terms.expiresAt);
    const signal = AbortSignal.any([t.signal, AbortSignal.timeout(10_000)]);
    await assert.rejects(f.buyer.prepare(await f.first.quote(2), signal), {
      code: SESSION_CODES.OPENING_PENDING,
    });
    assert.equal(signal.aborted, false);
  },
);

void test('a channel whose deposit is on its way is usable until it expires', async (t) => {
  const f = await leftOpening(t);
  const { terms, root } = f.fixture.a;
  let observed = 0;
  const eligible = (now: number) =>
    paidChannelEligibility(
      { GYBLOS_HOME: join(root, 'multi') },
      {
        payer: terms.buyer,
        network: terms.network,
        mint: terms.mint,
        nodeId: terms.sellerNodeId,
        owner: terms.owner,
      },
      () => now,
      async () => {
        observed++;
        return SESSION_STATES.CLOSED;
      },
      t.signal,
    );
  assert.deepEqual(await eligible(terms.expiresAt - 1), {
    blocker: null,
    channelRemainingAtomic: terms.depositAtomic,
    channelId: f.channelId,
  });
  assert.equal(observed, 0);
  assert.notEqual((await eligible(terms.expiresAt)).blocker, null);
  assert.equal(observed, 1);
});

async function markedUsedChannel(t: TestContext) {
  const fixture = await multisellerLoopback(null);
  t.after(fixture.close);
  const [offer] = fixture.offers;
  assert.ok(offer);
  let shown: OpeningStatus = OPENING_STATUS.PRESENT;
  Object.assign(fixture.a.buyerOptions, {
    openingStatus: async () => shown,
  });
  const used = createBuyerSessionPool(fixture.options);
  t.after(used.close);
  await used.execute(await offer.quote(1), offer.input, t.signal);
  await used.close();
  const store = await createBatchBuyer({
    ...fixture.a.buyerOptions,
    paths: batchPoolChannelPaths(fixture.paths, fixture.a.terms.sellerNodeId),
  });
  assert.equal(await store.openingRecovery?.claim(), true);
  await store.dispose();
  const row = async () => (await inspectBatchPool(fixture.paths))[0]?.stored;
  const left = await row();
  assert.equal(left?.openingPending, true);
  assert.equal(left.snapshot.cumulativeAtomic, '40');
  const closedBySeller = async () => {
    await fixture.a.seller().close();
    shown = OPENING_STATUS.UNKNOWN;
  };
  return { fixture, offer, row, closedBySeller };
}

void test(
  'picking a seller keeps the opening mark of a used channel while a request is still on its row',
  { timeout: 60_000 },
  async (t) => {
    const { fixture, offer, row } = await markedUsedChannel(t);
    const requestId = 'e'.repeat(32);
    const pool = await fixture.options.pool();
    await pool.begin(fixture.a.terms.sellerNodeId, requestId);
    await pool.dispose();
    const buyer = createBuyerSessionPool(fixture.options);
    t.after(buyer.close);
    assert.equal(await buyer.prepare(await offer.quote(2), t.signal), false);
    const [left] = await inspectBatchPool(fixture.paths);
    assert.equal(left?.requestId, requestId);
    assert.equal(left.stored?.openingPending, true);
    assert.equal(await buyer.unresolved(fixture.a.terms.sellerNodeId), false);
    await buyer.execute(await offer.quote(3), offer.input, t.signal);
    assert.equal((await row())?.snapshot.cumulativeAtomic, '80');
  },
);

void test(
  'a question on a used channel its seller closed is refused at once and the close is recorded',
  { timeout: 60_000 },
  async (t) => {
    const { fixture, offer, row, closedBySeller } = await markedUsedChannel(t);
    await closedBySeller();
    const buyer = createBuyerSessionPool(fixture.options);
    t.after(buyer.close);
    await assert.rejects(
      buyer.execute(
        await offer.quote(2),
        offer.input,
        AbortSignal.any([t.signal, AbortSignal.timeout(10_000)]),
      ),
      { code: SESSION_CODES.CLOSED },
    );
    assert.equal((await row())?.snapshot.state, SESSION_STATES.CLOSED);
    assert.equal((await inspectBatchPool(fixture.paths))[0]?.requestId, null);
  },
);

void test('a used channel is read on chain even when its last question left the opening marked', async (t) => {
  const { fixture, closedBySeller } = await markedUsedChannel(t);
  await closedBySeller();
  const { terms, root } = fixture.a;
  const eligible = await paidChannelEligibility(
    { GYBLOS_HOME: join(root, 'multi') },
    {
      payer: terms.buyer,
      network: terms.network,
      mint: terms.mint,
      nodeId: terms.sellerNodeId,
      owner: terms.owner,
    },
    fixture.a.now,
    async () => SESSION_STATES.CLOSED,
    t.signal,
  );
  assert.equal(eligible.blocker, SESSION_CODES.CLOSED);
});
