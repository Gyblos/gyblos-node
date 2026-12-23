import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { UnopenedQuoteError } from '@gyblos/node/batch-buyer';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { UnsentChannelRequestError } from '@gyblos/node/buyer-session';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { CONTROL_LIMITS } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { multisellerLoopback } from './support/multiseller-session';

async function exhaustedPool(
  t: { after(run: () => Promise<void>): void },
  renewalBudgetAtomic: string,
  both = false,
  renewalDeposit = '10000',
  renewalMs = 0,
  operationMs?: number,
) {
  const f = await multisellerLoopback(renewalBudgetAtomic);
  t.after(f.close);
  const policy = (depositAtomic: string) => ({
    depositAtomic,
    lifetimeMs: f.options.policy.lifetimeMs,
    withdrawDelaySeconds: f.options.policy.withdrawDelaySeconds,
    whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    renewalBudgetAtomic,
  });
  const open = (depositAtomic: string) =>
    createBuyerSessionPool({
      ...f.options,
      ...(operationMs && { transport: { operationMs } }),
      pool: async () => {
        const pool = await f.options.pool();
        return {
          ...pool,
          backend: async (id) => ({
            ...(await pool.backend(id)),
            availableBalance: async () => '1000000',
          }),
          renew: async (...renewal) => {
            await pool.renew(...renewal);
            f.a.time(f.a.now() + renewalMs);
          },
        };
      },
      policy: policy(depositAtomic),
    });
  let host = open(f.options.policy.depositAtomic);
  t.after(() => host.close());
  const offer = f.offers[0]!;
  for (const each of both ? f.offers : [offer])
    await host.execute(
      await each.quote(1),
      each.input,
      AbortSignal.timeout(10_000),
    );
  if (renewalDeposit !== f.options.policy.depositAtomic) {
    await host.close();
    host = open(renewalDeposit);
  }
  const [first] = (await inspectBatchPool(f.paths)).filter(
    (row) => row.terms.sellerNodeId === f.a.terms.sellerNodeId,
  );
  assert.ok(first?.stored?.snapshot.channelId);
  f.a.time(f.a.now() + 1);
  const ask = async (index = 2, signal = AbortSignal.timeout(10_000)) =>
    host.execute(
      await offer.quote(index, { maxAtomic: '9980' }),
      offer.input,
      signal,
    );
  return { f, offer, first, ask, host: () => host };
}

void test('the live limit refuses a renewal whose new deposit plus the other sellers live deposits exceeds it, before any deposit or catalog change', async (t) => {
  const { f, offer, ask } = await exhaustedPool(t, '20000', true, '10001');
  const before = await inspectBatchPool(f.paths);
  const calls = [...f.a.calls];
  await assert.rejects(ask(), { code: SESSION_CODES.LIMIT });
  assert.deepEqual(f.a.calls, calls);
  assert.equal(offer.generations(), 1);
  const after = await inspectBatchPool(f.paths);
  assert.deepEqual(
    after.map((row) => row.terms),
    before.map((row) => row.terms),
  );
  assert.deepEqual(
    after.map((row) => [row.requestId, row.uncertain]),
    before.map(() => [null, false]),
  );
});

void test('a question whose quote ends while the spent channel is closed and replaced asks for a new quote before it opens the next one', async (t) => {
  const { f, offer, ask } = await exhaustedPool(
    t,
    '20000',
    false,
    '10000',
    CONTROL_LIMITS.quoteLifetimeMs,
  );
  await assert.rejects(ask(), UnopenedQuoteError);
  assert.deepEqual(f.a.calls, ['deposit', 'refund']);
  assert.equal(offer.generations(), 1);
});

async function slowClose(t: TestContext, operationMs?: number) {
  const started = batchDeferred<void>();
  const landed = batchDeferred<void>();
  const closed = batchDeferred<void>();
  const pool = await exhaustedPool(
    {
      after: (run) =>
        t.after(() => {
          landed.resolve();
          return run();
        }),
    },
    '20000',
    false,
    '10000',
    0,
    operationMs,
  );
  const seller = pool.f.a.seller();
  const settle = seller.close.bind(seller);
  t.mock.method(seller, 'close', async () => {
    started.resolve();
    await landed.promise;
    return settle().finally(closed.resolve);
  });
  const land = async () => {
    landed.resolve();
    await closed.promise;
    await pool.f.settled();
  };
  return { ...pool, started: started.promise, land };
}

void test('a question that cannot wait for a slow close of its spent channel was never sent, and the channel closes once', async (t) => {
  const { f, offer, first, ask, land, host } = await slowClose(t, 300);
  await assert.rejects(
    ask(),
    (error: unknown) =>
      error instanceof UnsentChannelRequestError &&
      error.nodeId === f.a.terms.sellerNodeId &&
      error.code === PAID_EXECUTION_CODES.TIMEOUT,
  );
  assert.equal(offer.generations(), 1);
  assert.deepEqual(f.a.calls, ['deposit']);
  const [held] = await inspectBatchPool(f.paths);
  assert.equal(held?.requestId, null);
  assert.equal(
    held?.stored?.snapshot.channelId,
    first.stored?.snapshot.channelId,
  );
  await land();
  await host().reconcileNow(f.a.terms.sellerNodeId, t.signal);
  const [closed] = await inspectBatchPool(f.paths);
  assert.equal(closed?.stored?.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(offer.generations(), 1);
  assert.deepEqual(f.a.calls, ['deposit', 'refund']);
  assert.deepEqual(f.b.calls, []);
});

void test('a question that is stopped during the slow close of its spent channel ends as stopped', async (t) => {
  const { f, offer, ask, started } = await slowClose(t);
  const stop = new AbortController();
  const asked = ask(2, stop.signal);
  await Promise.race([started, asked]);
  stop.abort();
  await assert.rejects(
    asked,
    (error: unknown) => !(error instanceof UnsentChannelRequestError),
  );
  assert.equal(offer.generations(), 1);
  assert.deepEqual(f.a.calls, ['deposit']);
});
