import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { createBuyerBatchSession } from '@gyblos/node/batch-buyer';
import { createSellerBatchSession } from '@gyblos/node/batch-seller';
import {
  BATCH_METHODS,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { SESSION_STOP } from '@gyblos/protocol/session-stop';
import type { BatchConnection } from '@gyblos/transport-iroh/batch-client';

import { batchDeferred } from './support/batch-deferred';
import { batchOfferFixture } from './support/batch-iroh-offer';
import { batchLoopback } from './support/batch-loopback';
import { sessionRig } from './support/batch-session';

const STOP_ALPN = Buffer.from(SESSION_STOP.alpn).toString();

async function connected(t: TestContext) {
  const rig = await sessionRig();
  const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  const session = rig.seller();
  const service = createSellerBatchSession({
    session,
    terms: rig.terms,
    offers: () => [offers.live],
    now: rig.now,
  });
  const seen: string[] = [];
  let current: BatchConnection | undefined;
  let cuts: { method: BatchChannelRequest['method']; left: number } | undefined;
  const wire = await batchLoopback(
    {
      async exchange(...args) {
        const { method } = args[0];
        seen.push(method);
        if (cuts?.method !== method || cuts.left === 0)
          return service.exchange(...args);
        cuts.left--;
        current?.close(0n, []);
        throw new Error('synthetic closed connection');
      },
    },
    rig.terms,
  );
  const connect = wire.endpoint.connect.bind(wire.endpoint);
  let notices = 0;
  t.mock.method(
    wire.endpoint,
    'connect',
    async (...args: Parameters<typeof connect>) => {
      if (Buffer.from(args[1]).toString() !== STOP_ALPN)
        return (current = await connect(...args));
      notices++;
      return {
        remoteId: () => rig.terms.sellerNodeId,
        paths: () => [],
        closed: async () => undefined,
        close() {},
        openBi: () => Promise.reject(new Error('synthetic refused notice')),
      };
    },
  );
  const halt = new AbortController();
  const buyer = createBuyerBatchSession({
    ...wire,
    terms: rig.terms,
    buyer: rig.buyer,
    meter: offers.meter,
    now: rig.now,
    unresolved: async () => false,
    verify: async () => {},
    observe: rig.sellerOptions.observe,
    stopping: () => ({ halt: halt.signal }),
  });
  t.after(async () => {
    await buyer.disconnect();
    await buyer.settled();
    await wire.close();
    await rig.dispose();
  });
  return {
    offers,
    seen,
    ask: async (index: number) =>
      buyer.execute(await offers.quote(index), offers.input),
    cut: (method: BatchChannelRequest['method'], left: number) => {
      cuts = { method, left };
    },
    stop: () => halt.abort(),
    notices: () => notices,
    charged: () => rig.buyer.snapshot().cumulativeAtomic,
  };
}

void test('a preparation cut on a connection that was already open is sent once more', async (t) => {
  const f = await connected(t);
  await f.ask(1);
  f.cut(BATCH_METHODS.PREPARE, 1);
  f.seen.length = 0;
  assert.equal((await f.ask(2)).text, 'ok!');
  assert.deepEqual(f.seen.slice(0, 2), [
    BATCH_METHODS.PREPARE,
    BATCH_METHODS.PREPARE,
  ]);
  assert.equal(f.offers.generations(), 2);
  assert.equal(f.charged(), '80');
});

void test('a preparation cut twice ends as a question that was never sent', async (t) => {
  const f = await connected(t);
  await f.ask(1);
  f.cut(BATCH_METHODS.PREPARE, 2);
  f.seen.length = 0;
  await assert.rejects(f.ask(2), (error) => {
    assert.equal(classifyPaidError(error)?.neverSent, true);
    return true;
  });
  assert.deepEqual(f.seen, [BATCH_METHODS.PREPARE, BATCH_METHODS.PREPARE]);
  assert.equal(f.charged(), '40');
  assert.equal((await f.ask(3)).text, 'ok!');
});

void test('a question cut on its connection is sent once and may have reached the seller', async (t) => {
  const f = await connected(t);
  await f.ask(1);
  f.cut(BATCH_METHODS.EXECUTE, 1);
  f.seen.length = 0;
  await assert.rejects(f.ask(2), (error) => {
    assert.equal(classifyPaidError(error)?.neverSent, false);
    return true;
  });
  assert.equal(
    f.seen.filter((method) => method === BATCH_METHODS.EXECUTE).length,
    1,
  );
});

void test('a buyer whose notice is refused waits longer before each new connection', async (t) => {
  const f = await connected(t);
  const release = batchDeferred<void>();
  const generating = batchDeferred<void>();
  f.offers.generate(async (input) => {
    generating.resolve();
    await release.promise;
    await input.onText?.('ok!');
    return {
      text: 'ok!',
      finishReason: 'stop',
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
  const answer = f.ask(1);
  await generating.promise;
  f.stop();
  await sleep(1500);
  const notices = f.notices();
  release.resolve();
  await answer;
  assert.ok(notices >= 3 && notices <= 5, `${notices} connections`);
});
