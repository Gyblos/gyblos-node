import assert from 'node:assert/strict';
import { cp, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { buyerChannelRows } from '@gyblos/node/buyer-channels';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  createBatchBuyer,
  inspectBatchPool,
} from '@gyblos/payments-upto/batch-session';
import { CONTROL_LIMITS } from '@gyblos/protocol/constants';
import {
  OPENING_STATUS,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';

const STEPS = {
  ASKED: 'while it asks the chain for the opening data',
  STORED: 'once the opening data is stored',
  SIGNED: 'once the deposit is signed',
} as const;
type Step = (typeof STEPS)[keyof typeof STEPS];

type BatchStore = Parameters<
  NonNullable<Parameters<typeof createBatchBuyer>[0]['openingStatus']>
>[0];

async function openingAt(t: TestContext) {
  const fixture = await multisellerLoopback(null, '10000');
  t.after(fixture.close);
  const seller = fixture.a.terms.sellerNodeId;
  const home = join(fixture.a.root, 'multi');
  let aheadMs = 0;
  let reached = async (_step: Step) => {};
  let unmarked = async () => {};
  const { hints, now, payer } = fixture.a.buyerOptions;
  const row = async () =>
    (await inspectBatchPool(fixture.paths)).find(
      (entry) => entry.terms.sellerNodeId === seller,
    );
  Object.assign(fixture.a.buyerOptions, {
    now: () => now() + aheadMs,
    openingStatus: async () => OPENING_STATUS.PRESENT,
    hints: async () => {
      await reached(STEPS.ASKED);
      return hints();
    },
    payer: {
      ...payer,
      signTransactions: async (
        ...args: Parameters<typeof payer.signTransactions>
      ) => {
        await reached(STEPS.STORED);
        return payer.signTransactions(...args);
      },
      signMessages: async (...args: Parameters<typeof payer.signMessages>) => {
        await reached(STEPS.SIGNED);
        return payer.signMessages(...args);
      },
    },
  });
  const options = {
    ...fixture.options,
    now: () => fixture.options.now() + aheadMs,
    verify: async () => {
      const stored = (await row().catch(() => undefined))?.stored;
      if (stored?.snapshot.channelId && fixture.a.calls.length === 0)
        await unmarked();
    },
  };
  const buyer = (after = true) => {
    const opened = createBuyerSessionPool(options);
    if (after) t.after(opened.close);
    return opened;
  };
  return {
    fixture,
    seller,
    row,
    buyer,
    options,
    ahead: (ms: number) => (aheadMs = ms),
    at(step: Step, run: () => void | Promise<void>) {
      let ran = false;
      reached = async (current) => {
        if (current !== step || ran) return;
        ran = true;
        await run();
      };
    },
    beforeSending: (run: () => void | Promise<void>) => {
      let ran = false;
      unmarked = async () => {
        if (ran) return;
        ran = true;
        await run();
      };
    },
    async copied() {
      await cp(home, home + '.killed', {
        recursive: true,
        filter: (path) => !path.includes('lock'),
      });
    },
    async restored() {
      await rm(home, { recursive: true });
      await rename(home + '.killed', home);
    },
  };
}
type Opening = Awaited<ReturnType<typeof openingAt>>;

async function bothAnswer(
  { fixture, row }: Opening,
  buyer: ReturnType<Opening['buyer']>,
  signal: AbortSignal,
) {
  const [first, second] = fixture.offers;
  assert.ok(first && second);
  await buyer.execute(await second.quote(4), second.input, signal);
  await buyer.execute(await first.quote(5), first.input, signal);
  const asked = await row();
  assert.equal(asked?.uncertain, false);
  assert.equal(asked.stored?.snapshot.cumulativeAtomic !== '0', true);
  assert.equal(fixture.a.calls.filter((call) => call === 'deposit').length, 1);
}

for (const step of Object.values(STEPS))
  for (const how of ['stopping a question', 'closing the buyer'] as const)
    void test(
      `${how} ${step} leaves every seller usable`,
      { timeout: 60_000 },
      async (t) => {
        const opening = await openingAt(t);
        const { fixture, at, row } = opening;
        const buyer = opening.buyer();
        const [first] = fixture.offers;
        assert.ok(first);
        const stop = new AbortController();
        const closing: Promise<void>[] = [];
        at(step, () => {
          if (how === 'stopping a question') stop.abort();
          else closing.push(buyer.close());
        });
        await assert.rejects(
          buyer.execute(await first.quote(1), first.input, stop.signal),
        );
        await Promise.all(closing);
        assert.deepEqual(fixture.a.calls, []);
        const left = await row();
        assert.equal(left?.requestId, null);
        assert.equal(left.uncertain, false);
        await bothAnswer(
          opening,
          how === 'stopping a question' ? buyer : opening.buyer(),
          t.signal,
        );
      },
    );

for (const step of Object.values(STEPS))
  void test(
    `a buyer killed ${step} can pay every seller again`,
    { timeout: 60_000 },
    async (t) => {
      const opening = await openingAt(t);
      const { fixture, at, row, copied, restored } = opening;
      const killed = opening.buyer(false);
      const [first] = fixture.offers;
      assert.ok(first);
      const stop = new AbortController();
      at(step, async () => {
        await copied();
        stop.abort();
      });
      await assert.rejects(
        killed.execute(await first.quote(1), first.input, stop.signal),
      );
      await killed.close();
      await restored();
      assert.equal((await row())?.uncertain, true);

      const buyer = opening.buyer();
      await buyer.returnExpired(t.signal);
      const freed = await row();
      assert.equal(freed?.requestId, null);
      assert.equal(freed.uncertain, false);
      assert.deepEqual(
        buyerChannelRows(await inspectBatchPool(fixture.paths), Date.now()),
        [],
      );
      await bothAnswer(opening, buyer, t.signal);
    },
  );

for (const how of ['stopped', 'left without a valid quote'] as const)
  void test(
    `a question ${how} between signing the deposit and sending it is not shown as an open channel, and the next one uses it`,
    { timeout: 60_000 },
    async (t) => {
      const opening = await openingAt(t);
      const { fixture, beforeSending, ahead } = opening;
      const buyer = opening.buyer();
      const [first] = fixture.offers;
      assert.ok(first);
      const stop = new AbortController();
      beforeSending(() => {
        if (how === 'stopped') stop.abort();
        else ahead(CONTROL_LIMITS.quoteLifetimeMs + 1);
      });
      await assert.rejects(
        buyer.execute(await first.quote(1), first.input, stop.signal),
      );
      ahead(0);
      assert.deepEqual(fixture.a.calls, []);
      const [listed] = buyerChannelRows(
        await inspectBatchPool(fixture.paths),
        Date.now(),
      );
      assert.equal(listed?.depositPending, true);
      await bothAnswer(opening, buyer, t.signal);
      const [used] = buyerChannelRows(
        await inspectBatchPool(fixture.paths),
        Date.now(),
      );
      assert.equal(used?.channelId, listed.channelId);
    },
  );

void test(
  'a buyer killed between signing the deposit and sending it asks the chain before using that channel',
  { timeout: 60_000 },
  async (t) => {
    const opening = await openingAt(t);
    const { fixture, seller, beforeSending, row, copied, restored } = opening;
    const killed = opening.buyer(false);
    const [first, second] = fixture.offers;
    assert.ok(first && second);
    const stop = new AbortController();
    beforeSending(async () => {
      await copied();
      stop.abort();
    });
    await assert.rejects(
      killed.execute(await first.quote(1), first.input, stop.signal),
    );
    await killed.close();
    await restored();

    let checked = 0;
    Object.assign(fixture.a.buyerOptions, {
      openingStatus: async (store: BatchStore) => {
        if (store.read().terms.sellerNodeId !== seller)
          return OPENING_STATUS.PRESENT;
        checked++;
        return OPENING_STATUS.ABSENT;
      },
    });
    const buyer = opening.buyer();
    await buyer.returnExpired(t.signal);
    const freed = await row();
    assert.equal(freed?.requestId, null);
    assert.equal(freed.stored?.openingPending, true);
    await buyer.execute(await second.quote(2), second.input, t.signal);
    await assert.rejects(
      buyer.execute(await first.quote(3), first.input, t.signal),
      { code: SESSION_CODES.OPENING_ABSENT },
    );
    assert.equal(checked > 0, true);
    assert.deepEqual(fixture.a.calls, []);
  },
);

void test(
  'a buyer killed after marking the next question of a used channel is freed by the job, with no question sent',
  { timeout: 60_000 },
  async (t) => {
    const opening = await openingAt(t);
    const { fixture, seller, row } = opening;
    const killed = opening.buyer(false);
    const [first] = fixture.offers;
    assert.ok(first);
    await killed.execute(await first.quote(1), first.input, t.signal);
    await killed.close();
    const pool = await fixture.options.pool();
    await pool.begin(seller, 'e'.repeat(32));
    const channel = await createBatchBuyer({
      ...fixture.a.buyerOptions,
      paths: batchPoolChannelPaths(fixture.paths, seller),
    });
    assert.equal(await channel.openingRecovery?.claim(), true);
    await channel.dispose();
    await pool.dispose();

    const buyer = opening.buyer();
    await buyer.returnExpired(t.signal);
    const freed = await row();
    assert.equal(freed?.requestId, null);
    assert.equal(freed.uncertain, false);
    await bothAnswer(opening, buyer, t.signal);
  },
);
