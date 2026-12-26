// Two seller channels run independently; durable live ownership never becomes a recovery operation.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { multisellerLoopback } from './support/multiseller-session';
import { poolUnresolved } from './support/pool-unresolved';

function completed() {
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
}
void test(
  'B completes while A is generating and A is reused afterward without another deposit',
  { timeout: 30_000 },
  async (t) => {
    const fixture = await multisellerLoopback();
    const buyer = createBuyerSessionPool(fixture.options);
    const started = batchDeferred<void>();
    const finish = batchDeferred<void>();
    fixture.offers[0]!.generate(async () => {
      started.resolve();
      await finish.promise;
      return completed();
    });
    t.after(async () => {
      finish.resolve();
      await buyer.close();
      await fixture.close();
    });
    const a = buyer.execute(
      await fixture.offers[0]!.quote(1),
      fixture.offers[0]!.input,
      t.signal,
    );
    await started.promise;
    try {
      const b = await buyer.execute(
        await fixture.offers[1]!.quote(2),
        fixture.offers[1]!.input,
        t.signal,
      );
      assert.equal(b.value.text, 'ok!');
      await assert.rejects(
        buyer.execute(
          await fixture.offers[0]!.quote(3),
          fixture.offers[0]!.input,
          t.signal,
        ),
        { code: SESSION_CODES.BUSY },
      );
      assert.deepEqual(fixture.a.calls, ['deposit']);
      assert.deepEqual(fixture.b.calls, ['deposit']);
    } finally {
      finish.resolve();
      await a;
    }
    await buyer.execute(
      await fixture.offers[0]!.quote(4),
      fixture.offers[0]!.input,
      t.signal,
    );
    assert.equal(fixture.offers[0]!.generations(), 2);
    assert.deepEqual(fixture.a.calls, ['deposit']);
  },
);
void test(
  'preflight reports no unresolved obligation for a live owned request and settlement remains exclusive',
  { timeout: 30_000 },
  async (t) => {
    const fixture = await multisellerLoopback();
    const buyer = createBuyerSessionPool(fixture.options);
    const started = batchDeferred<void>();
    const finish = batchDeferred<void>();
    fixture.offers[0]!.generate(async () => {
      started.resolve();
      await finish.promise;
      return completed();
    });
    t.after(async () => {
      finish.resolve();
      await buyer.close();
      await fixture.close();
    });
    const a = buyer.execute(
      await fixture.offers[0]!.quote(1),
      fixture.offers[0]!.input,
      t.signal,
    );
    await started.promise;
    try {
      assert.equal(await poolUnresolved(buyer), false);
      await assert.rejects(buyer.settle(AbortSignal.timeout(1000)), {
        code: SESSION_CODES.BUSY,
      });
    } finally {
      finish.resolve();
      await a;
    }
  },
);
void test(
  'remote busy before a prompt clears only its unsent intent and permits another seller',
  { timeout: 30_000 },
  async (t) => {
    const fixture = await multisellerLoopback();
    const buyer = createBuyerSessionPool(fixture.options);
    t.after(async () => {
      await buyer.close();
      await fixture.close();
    });
    fixture.offers[0]!.busy(true);
    await assert.rejects(
      buyer.execute(
        await fixture.offers[0]!.quote(1),
        fixture.offers[0]!.input,
        t.signal,
      ),
      { name: 'UnsentSellerBusyError' },
    );
    assert.equal(await poolUnresolved(buyer), false);
    assert.equal(fixture.offers[0]!.generations(), 0);
    assert.deepEqual(fixture.a.calls, []);
    fixture.offers[0]!.busy(false);
    await buyer.execute(
      await fixture.offers[0]!.quote(2),
      fixture.offers[0]!.input,
      t.signal,
    );
    fixture.offers[0]!.busy(true);
    await assert.rejects(
      buyer.execute(
        await fixture.offers[0]!.quote(3),
        fixture.offers[0]!.input,
        t.signal,
      ),
      { name: 'UnsentSellerBusyError' },
    );
    assert.equal(await poolUnresolved(buyer), false);
    await buyer.execute(
      await fixture.offers[1]!.quote(4),
      fixture.offers[1]!.input,
      t.signal,
    );
    assert.deepEqual(fixture.a.calls, ['deposit']);
  },
);
void test(
  'uncertainty in A preserves an already sent B response and blocks only new requests to A',
  { timeout: 30_000 },
  async (t) => {
    const fixture = await multisellerLoopback();
    const buyer = createBuyerSessionPool(fixture.options);
    const aStarted = batchDeferred<void>();
    const bStarted = batchDeferred<void>();
    const failA = batchDeferred<void>();
    const finishB = batchDeferred<void>();
    fixture.offers[0]!.generate(async () => {
      aStarted.resolve();
      await failA.promise;
      return completed();
    });
    t.mock.method(fixture.a.seller(), 'accept', async () => {
      throw new Error('Synthetic interrupted A');
    });
    fixture.offers[1]!.generate(async () => {
      bStarted.resolve();
      await finishB.promise;
      return completed();
    });
    t.after(async () => {
      failA.resolve();
      finishB.resolve();
      await buyer.close();
      await fixture.close();
    });
    const a = buyer.execute(
      await fixture.offers[0]!.quote(1),
      fixture.offers[0]!.input,
      t.signal,
    );
    await aStarted.promise;
    const b = buyer.execute(
      await fixture.offers[1]!.quote(2),
      fixture.offers[1]!.input,
      t.signal,
    );
    await bStarted.promise;
    failA.resolve();
    assert.equal((await a).value.text, 'ok!');
    assert.equal(await poolUnresolved(buyer), true);
    finishB.resolve();
    assert.equal((await b).value.text, 'ok!');
    await assert.rejects(
      buyer.execute(
        await fixture.offers[0]!.quote(3),
        fixture.offers[0]!.input,
        t.signal,
      ),
      { code: SESSION_CODES.UNVERIFIED },
    );
    await buyer.execute(
      await fixture.offers[1]!.quote(4),
      fixture.offers[1]!.input,
      t.signal,
    );
    assert.equal(fixture.offers[0]!.generations(), 1);
    assert.equal(fixture.offers[1]!.generations(), 2);
  },
);

void test(
  'concurrent new sellers cannot both allocate the same remaining shared deposit authority',
  { timeout: 30_000 },
  async (t) => {
    const fixture = await multisellerLoopback('10000');
    const buyer = createBuyerSessionPool(fixture.options);
    t.after(async () => {
      await buyer.close();
      await fixture.close();
    });
    const quotes = await Promise.all(
      fixture.offers.map((offer, index) => offer.quote(index + 1)),
    );
    const results = await Promise.allSettled(
      quotes.map((quote, index) =>
        buyer.execute(quote, fixture.offers[index]!.input, t.signal),
      ),
    );
    assert.equal(
      results.filter((result) => result.status === 'fulfilled').length,
      1,
    );
    const failed = results.find((result) => result.status === 'rejected');
    assert.ok(failed && failed.status === 'rejected');
    assert.equal(failed.reason.code, SESSION_CODES.LIMIT);
    assert.equal(
      [...fixture.a.calls, ...fixture.b.calls].filter(
        (call) => call === 'deposit',
      ).length,
      1,
    );
    assert.equal(
      fixture.offers.reduce((sum, offer) => sum + offer.generations(), 0),
      1,
    );
  },
);
const SLOW_SETUP_MS = 1600;

function settled(task: Promise<unknown>) {
  return task.then(
    () => 'fulfilled',
    (error: unknown) => error,
  );
}

async function uncertainALeavesHeldB(t: TestContext, setupDelayMs: number) {
  const fixture = await multisellerLoopback();
  const paused = batchDeferred<void>();
  const resume = batchDeferred<void>();
  const aStarted = batchDeferred<void>();
  const failA = batchDeferred<void>();
  fixture.offers[0]!.generate(async () => {
    aStarted.resolve();
    await failA.promise;
    throw new Error('Synthetic A failure');
  });
  let bStreams = 0;
  const buyer = createBuyerSessionPool({
    ...fixture.options,
    endpoint: {
      ...fixture.options.endpoint,
      connect: async (...args) => {
        const connection = await fixture.options.endpoint.connect(...args);
        return {
          remoteId: () => connection.remoteId(),
          paths: () => connection.paths(),
          close: (...input) => connection.close(...input),
          closed: () => connection.closed(),
          openBi: async () => {
            if (args[0].id().toString() === fixture.b.terms.sellerNodeId) {
              bStreams += 1;
              if (bStreams === 3) {
                paused.resolve();
                await resume.promise;
              } else if (bStreams < 3 && setupDelayMs > 0)
                await delay(setupDelayMs);
            }
            return connection.openBi();
          },
        };
      },
    },
  });
  t.after(async () => {
    resume.resolve();
    failA.resolve();
    await buyer.close();
    await fixture.close();
  });
  const aRun = buyer.execute(
    await fixture.offers[0]!.quote(1),
    fixture.offers[0]!.input,
    t.signal,
  );
  assert.equal(
    await Promise.race([aStarted.promise.then(() => 'started'), settled(aRun)]),
    'started',
    'A settled before it started generating',
  );
  const bRun = buyer.execute(
    await fixture.offers[1]!.quote(2),
    fixture.offers[1]!.input,
    t.signal,
  );
  assert.equal(
    await Promise.race([paused.promise.then(() => 'paused'), settled(bRun)]),
    'paused',
    'B settled before its first prompt stream',
  );
  failA.resolve();
  await assert.rejects(aRun);
  resume.resolve();
  assert.equal((await bRun).value.finishReason, ENGINE_DONE_REASONS.STOP);
  assert.equal(fixture.offers[1]!.generations(), 1);
}

void test(
  'A becoming uncertain leaves B alone while held immediately before its first prompt write',
  { timeout: 30_000 },
  (t) => uncertainALeavesHeldB(t, 0),
);

void test(
  'A becoming uncertain leaves B alone while held before its first prompt write after a slow channel setup',
  { timeout: 30_000 },
  (t) => uncertainALeavesHeldB(t, SLOW_SETUP_MS),
);

void test(
  'uncertain close skips a live seller lease even past the courtesy window',
  { timeout: 30000 },
  async (t) => {
    const f = await multisellerLoopback(null);
    const started = batchDeferred<void>();
    const finish = batchDeferred<void>();
    let withdrawals = 0;
    const buyer = createBuyerSessionPool({
      ...f.options,
      withdrawExpired: async () => {
        withdrawals++;
        return undefined;
      },
    });
    t.after(async () => {
      finish.resolve();
      await buyer.close();
      await f.close();
    });
    const offer = f.offers[0]!;
    offer.generate(async () => {
      started.resolve();
      await finish.promise;
      return completed();
    });
    const time = f.a.now();
    const answer = buyer.execute(await offer.quote(1), offer.input, t.signal);
    await started.promise;
    try {
      f.a.time(
        f.a.terms.expiresAt + BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs,
      );
      await buyer.returnExpired(t.signal);
      assert.equal(withdrawals, 0);
    } finally {
      f.a.time(time);
      finish.resolve();
      assert.equal((await answer).value.text, 'ok!');
    }
  },
);
