import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { BATCH_METHODS, batchFail } from '@gyblos/protocol/batch-channel';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import {
  OPENING_STATUS,
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { multisellerLoopback } from './support/multiseller-session';
import { poolUnresolved } from './support/pool-unresolved';

async function twoChannels(t: { after(run: () => Promise<void>): void }) {
  const f = await multisellerLoopback();
  t.after(f.close);
  const signal = new AbortController().signal;
  const first = createBuyerSessionPool(f.options);
  await first.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal);
  await first.execute(await f.offers[1]!.quote(2), f.offers[1]!.input, signal);
  await first.close();
  return f;
}

function row(rows: Awaited<ReturnType<typeof inspectBatchPool>>, id: string) {
  return rows.find((entry) => entry.terms.sellerNodeId === id);
}

void test('closing one channel on purpose settles it with its seller and leaves the other open', async (t) => {
  const f = await twoChannels(t);
  const before = row(await inspectBatchPool(f.paths), f.a.terms.sellerNodeId);
  assert.ok(before?.stored);
  const buyer = createBuyerSessionPool(f.options);
  t.after(buyer.close);
  const closed = await buyer.closeChannel(
    f.a.terms.sellerNodeId,
    AbortSignal.timeout(5000),
  );
  const used = BigInt(before.stored.snapshot.cumulativeAtomic);
  assert.equal(closed.channelId, before.stored.snapshot.channelId);
  assert.deepEqual(closed.settlement, {
    chargedAtomic: String(used),
    refundedAtomic: String(BigInt(before.terms.depositAtomic) - used),
  });
  const rows = await inspectBatchPool(f.paths);
  const a = row(rows, f.a.terms.sellerNodeId);
  assert.equal(a?.stored?.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(a?.refundedAtomic, closed.settlement?.refundedAtomic);
  assert.equal(
    row(rows, f.b.terms.sellerNodeId)?.stored?.snapshot.state,
    SESSION_STATES.OPEN,
  );
  assert.deepEqual(f.a.calls, ['deposit', 'refund']);
  assert.deepEqual(f.b.calls, ['deposit']);
});

void test('a seller that does not answer leaves the channel open and reports no settlement', async (t) => {
  const f = await twoChannels(t);
  const buyer = createBuyerSessionPool({
    ...f.options,
    operationMs: 1000,
    endpoint: {
      ...f.options.endpoint,
      connect: async () => {
        throw new Error('synthetic seller offline');
      },
    },
  });
  t.after(buyer.close);
  const before = row(await inspectBatchPool(f.paths), f.a.terms.sellerNodeId);
  const closed = await buyer.closeChannel(
    f.a.terms.sellerNodeId,
    AbortSignal.timeout(5000),
  );
  assert.equal(closed.channelId, before?.stored?.snapshot.channelId);
  assert.equal(closed.settlement, undefined);
  const after = row(await inspectBatchPool(f.paths), f.a.terms.sellerNodeId);
  assert.equal(after?.stored?.snapshot.state, SESSION_STATES.OPEN);
  assert.equal(after?.uncertain, false);
  assert.deepEqual(f.a.calls, ['deposit']);
});

void test('a seller that is busy with another buyer is asked again until it settles the channel', async (t) => {
  const f = await twoChannels(t);
  const service = f.services[0]!;
  const exchange = service.exchange.bind(service);
  let refused = 0;
  t.mock.method(
    service,
    'exchange',
    async (...args: Parameters<typeof exchange>) => {
      if (args[0].method !== BATCH_METHODS.CLOSE || refused === 2)
        return exchange(...args);
      refused++;
      return batchFail(SESSION_CODES.BUSY);
    },
  );
  const buyer = createBuyerSessionPool(f.options);
  t.after(buyer.close);
  const closed = await buyer.closeChannel(
    f.a.terms.sellerNodeId,
    AbortSignal.timeout(10000),
  );
  assert.equal(refused, 2);
  assert.ok(closed.settlement, 'the cooperative settlement is returned');
  assert.deepEqual(f.a.calls, ['deposit', 'refund']);
});

void test('a channel is never closed while a request is in flight', async (t) => {
  const f = await multisellerLoopback();
  const buyer = createBuyerSessionPool(f.options);
  const started = batchDeferred<void>();
  const finish = batchDeferred<void>();
  f.offers[0]!.generate(async () => {
    started.resolve();
    await finish.promise;
    return {
      text: 'ok!',
      finishReason: ENGINE_DONE_REASONS.STOP,
      usage: {
        inputTokens: 2,
        outputTokens: 3,
        totalDurationNs: 0,
        loadDurationNs: 0,
        inputDurationNs: 0,
        outputDurationNs: 0,
      },
    };
  });
  t.after(async () => {
    finish.resolve();
    await buyer.close();
    await f.close();
  });
  const running = buyer.execute(
    await f.offers[0]!.quote(1),
    f.offers[0]!.input,
    AbortSignal.timeout(5000),
  );
  await started.promise;
  try {
    await assert.rejects(
      buyer.closeChannel(f.a.terms.sellerNodeId, AbortSignal.timeout(1000)),
      { code: SESSION_CODES.BUSY },
    );
  } finally {
    finish.resolve();
    await running;
  }
  assert.deepEqual(f.a.calls, ['deposit']);
});

void test('an uncertain payment on the channel refuses the close and keeps it blocked', async (t) => {
  const f = await multisellerLoopback();
  const buyer = createBuyerSessionPool(f.options);
  t.after(async () => {
    await buyer.close();
    await f.close();
  });
  t.mock.method(f.a.seller(), 'accept', async () => {
    throw new Error('synthetic lost approval');
  });
  await buyer.execute(
    await f.offers[0]!.quote(1),
    f.offers[0]!.input,
    new AbortController().signal,
  );
  await assert.rejects(
    buyer.closeChannel(f.a.terms.sellerNodeId, AbortSignal.timeout(1000)),
    { code: SESSION_CODES.UNVERIFIED },
  );
  assert.equal(await poolUnresolved(buyer), true);
  assert.deepEqual(f.a.calls, ['deposit']);
});

void test('closing a seller without a channel in the pool is refused', async (t) => {
  const f = await twoChannels(t);
  const buyer = createBuyerSessionPool(f.options);
  t.after(buyer.close);
  await assert.rejects(
    buyer.closeChannel('78'.repeat(32), AbortSignal.timeout(1000)),
    { code: SESSION_CODES.INVALID },
  );
});

void test('a seller that settles after one operation step but within its close sequence still closes cooperatively', async (t) => {
  const f = await twoChannels(t);
  const seller = f.a.seller();
  const close = seller.close.bind(seller);
  t.mock.method(seller, 'close', async () => {
    await delay(600);
    return close();
  });
  const buyer = createBuyerSessionPool({
    ...f.options,
    operationMs: 300,
    transport: { operationMs: 300 },
  });
  t.after(buyer.close);
  const closed = await buyer.closeChannel(
    f.a.terms.sellerNodeId,
    AbortSignal.timeout(10000),
  );
  assert.ok(closed.settlement, 'the cooperative settlement is returned');
  assert.deepEqual(f.a.calls, ['deposit', 'refund']);
});

function marked(
  f: Awaited<ReturnType<typeof twoChannels>>,
  change: { pending?: boolean; openingPending?: true },
) {
  return createBuyerSessionPool({
    ...f.options,
    pool: async () => {
      const pool = await f.options.pool();
      return {
        ...pool,
        list: async () =>
          (await pool.list()).map((entry) =>
            entry.stored && entry.terms.sellerNodeId === f.a.terms.sellerNodeId
              ? { ...entry, stored: { ...entry.stored, ...change } }
              : entry,
          ),
      };
    },
  });
}

void test('a channel with a pending request or a pending opening is refused like the expiry check refuses it', async (t) => {
  const f = await twoChannels(t);
  const pending = marked(f, { pending: true });
  t.after(pending.close);
  await assert.rejects(
    pending.closeChannel(f.a.terms.sellerNodeId, AbortSignal.timeout(2000)),
    { code: SESSION_CODES.UNVERIFIED },
  );
  await pending.close();
  const opening = marked(f, { openingPending: true });
  t.after(opening.close);
  await assert.rejects(
    opening.closeChannel(f.a.terms.sellerNodeId, AbortSignal.timeout(2000)),
    { code: SESSION_CODES.OPENING_PENDING },
  );
  assert.deepEqual(f.a.calls, ['deposit']);
});

for (const { chain, status, code } of [
  {
    chain: 'shows its deposit',
    status: OPENING_STATUS.PRESENT,
    code: undefined,
  },
  {
    chain: 'does not show its deposit yet',
    status: OPENING_STATUS.UNKNOWN,
    code: SESSION_CODES.OPENING_PENDING,
  },
])
  void test(`closing a channel that an earlier run left opening checks it first: the chain ${chain}`, async (t) => {
    const f = await multisellerLoopback();
    t.after(f.close);
    const { sellerNodeId, depositAtomic } = f.a.terms;
    const [offer] = f.offers;
    assert.ok(offer);
    const earlier = createBuyerSessionPool(f.options);
    await earlier.prepare(await offer.quote(1), t.signal);
    await earlier.close();
    const { state } = batchPoolChannelPaths(f.paths, sellerNodeId);
    const journal = JSON.parse(await readFile(state, 'utf8'));
    journal.pending['gyblos:opening:sent'] = journal.channelId;
    await writeFile(state, JSON.stringify(journal));
    Object.assign(f.a.buyerOptions, { openingStatus: async () => status });

    const buyer = createBuyerSessionPool(f.options);
    t.after(buyer.close);
    const closing = buyer.closeChannel(sellerNodeId, AbortSignal.timeout(5000));
    if (code) {
      await assert.rejects(closing, { code });
      assert.deepEqual(f.a.calls, ['deposit']);
      return;
    }
    assert.deepEqual((await closing).settlement, {
      chargedAtomic: '0',
      refundedAtomic: depositAtomic,
    });
    const closed = row(await inspectBatchPool(f.paths), sellerNodeId);
    assert.equal(closed?.stored?.snapshot.state, SESSION_STATES.CLOSED);
    assert.equal(closed.refundedAtomic, depositAtomic);
  });
