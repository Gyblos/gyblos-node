import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import type { BatchSellerRegistryEntry } from '@gyblos/payments-upto/batch-session';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  buildBatchExecutionRequest,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { batchOfferFixture } from './support/batch-iroh-offer';
import { sessionRig } from './support/batch-session';

const OTHER = '56'.repeat(32);
type Method = typeof BATCH_METHODS.PREPARE | typeof BATCH_METHODS.OPEN;

async function twoBuyers(t: TestContext) {
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  const terms = { ...rig.terms, buyerNodeId: OTHER };
  const other = await batchOfferFixture(terms, rig.owner, rig.now);
  const holds = new Map<string, Promise<void>>();
  const reached = batchDeferred<void>();
  const wait = async (step: string) => {
    const hold = holds.get(step);
    if (!hold) return;
    reached.resolve();
    await hold;
  };
  const indexed: BatchSellerRegistryEntry[] = [];
  let creates = 0;
  const host = await startSellerSessionHost({
    registry: {
      list: async () => [],
      permits: async (peer, retained) => {
        retained?.(indexed);
        if (peer === OTHER) await wait('other');
        return true;
      },
      backend: () => ({
        inspect: async () => undefined,
        create: async () => {
          creates++;
          await wait('opening');
          return rig.seller();
        },
      }),
      async dispose() {},
    },
    description: rig.terms,
    owner: rig.terms.owner,
    nodeId: rig.terms.sellerNodeId,
    now: rig.now,
    offers: () => [offers.live],
  });
  const payload = await rig.buyer.open();
  let sent = 0;
  const exchange = (
    method: string,
    params: object,
    peer = rig.terms.buyerNodeId,
  ) =>
    host.service.exchange(
      parseBatchChannelRequest({
        version: BATCH_CHANNEL.version,
        requestId: String(sent).padStart(32, '0'),
        method,
        params,
      }),
      peer,
      new AbortController().signal,
    );
  const send = async (method: Method, peer?: string) => {
    const own = peer === OTHER ? terms : rig.terms;
    const quote = await (peer === OTHER ? other : offers).quote(++sent);
    const params =
      method === BATCH_METHODS.OPEN
        ? { terms: own, quote, payload }
        : { terms: own, quote };
    return exchange(method, params, peer);
  };
  const { channelId } = rig.buyer.snapshot();
  return {
    rig,
    offers,
    host,
    send,
    ask: async () =>
      exchange(
        BATCH_METHODS.EXECUTE,
        buildBatchExecutionRequest(
          channelId,
          await offers.quote(++sent),
          offers.input,
        ),
      ),
    snapshot: () => exchange(BATCH_METHODS.SNAPSHOT, { channelId }),
    index: () =>
      indexed.push({
        buyerNodeId: rig.terms.buyerNodeId,
        stored: {
          terms: rig.terms,
          snapshot: rig.seller().snapshot(),
          pending: false,
          recoverable: false,
          lastActivity: 0,
        },
      }),
    creates: () => creates,
    hold(step: 'opening' | 'other') {
      const held = batchDeferred<void>();
      holds.set(step, held.promise);
      t.after(() => held.resolve());
      return { reached: reached.promise, release: () => held.resolve() };
    },
  };
}

const opened = (
  reply: Awaited<ReturnType<Awaited<ReturnType<typeof twoBuyers>>['send']>>,
) => 'snapshot' in reply && reply.snapshot.state === SESSION_STATES.OPEN;

void test('a new buyer opens its channel while the seller serves another buyer', async (t) => {
  const f = await twoBuyers(t);
  t.after(f.host.close);
  const held = f.hold('other');
  const serving = f.send(BATCH_METHODS.PREPARE, OTHER);
  await Promise.race([held.reached, serving]);
  assert.ok(opened(await f.send(BATCH_METHODS.OPEN)));
  assert.deepEqual(f.rig.calls, ['deposit']);
  held.release();
  assert.ok('terms' in (await serving));
});

void test('the seller knows which buyers have an open channel', async (t) => {
  const f = await twoBuyers(t);
  t.after(f.host.close);
  const { buyerNodeId } = f.rig.terms;
  const open = (peer: string) => f.host.service.channelOpen?.(peer);
  assert.equal(open(buyerNodeId), false);
  await f.send(BATCH_METHODS.PREPARE);
  assert.equal(open(buyerNodeId), false);
  const held = f.hold('opening');
  const opening = f.send(BATCH_METHODS.OPEN);
  await Promise.race([held.reached, opening]);
  assert.equal(open(buyerNodeId), false);
  held.release();
  assert.ok(opened(await opening));
  assert.equal(open(buyerNodeId), true);
  assert.equal(open(OTHER), false);
});

void test('a new buyer opens its channel while the model answers', async (t) => {
  const f = await twoBuyers(t);
  t.after(f.host.close);
  await f.send(BATCH_METHODS.PREPARE);
  f.offers.busy(true);
  assert.ok(opened(await f.send(BATCH_METHODS.OPEN)));
  assert.deepEqual(f.rig.calls, ['deposit']);
});

for (const [name, checking, code] of [
  ['failed', false, PAID_EXECUTION_CODES.ENGINE],
  ['failed and is being checked', true, PAID_EXECUTION_CODES.BUSY],
] as const)
  void test(`a seller whose model ${name} takes no deposit`, async (t) => {
    const f = await twoBuyers(t);
    t.after(f.host.close);
    f.offers.down(true);
    f.offers.busy(checking);
    await assert.rejects(f.send(BATCH_METHODS.OPEN), { code });
    assert.equal(f.creates(), 0);
    assert.deepEqual(f.rig.calls, []);
  });

void test('a second new buyer waits while the seller opens a channel for the first', async (t) => {
  const f = await twoBuyers(t);
  t.after(f.host.close);
  const held = f.hold('opening');
  const opening = f.send(BATCH_METHODS.OPEN);
  await Promise.race([held.reached, opening]);
  await assert.rejects(f.send(BATCH_METHODS.OPEN, OTHER), {
    code: SESSION_CODES.BUSY,
  });
  assert.equal(f.creates(), 1);
  assert.ok('terms' in (await f.send(BATCH_METHODS.PREPARE, OTHER)));
  held.release();
  assert.ok(opened(await opening));
});

void test('an opening in progress does not hold back another buyer and is not closed by it', async (t) => {
  const f = await twoBuyers(t);
  t.after(f.host.close);
  const dispose = t.mock.method(f.rig.seller(), 'dispose');
  const held = f.hold('opening');
  const opening = f.send(BATCH_METHODS.OPEN);
  await Promise.race([held.reached, opening]);
  assert.ok('terms' in (await f.send(BATCH_METHODS.PREPARE, OTHER)));
  held.release();
  assert.ok(opened(await opening));
  assert.equal(dispose.mock.callCount(), 0);
});

void test('a buyer that comes back while the seller puts its old channel away waits for that first', async (t) => {
  const f = await twoBuyers(t);
  t.after(f.host.close);
  assert.ok(opened(await f.send(BATCH_METHODS.OPEN)));
  const started = batchDeferred<void>();
  const away = batchDeferred<void>();
  t.after(() => away.resolve());
  const putAway = t.mock.method(f.rig.seller(), 'dispose', async () => {
    started.resolve();
    await away.promise;
  });
  const serving = f.send(BATCH_METHODS.PREPARE, OTHER);
  await Promise.race([started.promise, serving]);
  const returning = f.send(BATCH_METHODS.OPEN);
  await delay(100);
  assert.equal(f.creates(), 1);
  away.resolve();
  putAway.mock.restore();
  assert.ok('terms' in (await serving));
  await returning.catch(() => undefined);
  assert.equal(f.creates(), 2);
});

void test('the seller holds one opening per buyer and refuses anything else from that buyer meanwhile', async (t) => {
  const f = await twoBuyers(t);
  t.after(f.host.close);
  const held = f.hold('opening');
  const opening = f.send(BATCH_METHODS.OPEN);
  await Promise.race([held.reached, opening]);
  for (const method of [BATCH_METHODS.OPEN, BATCH_METHODS.PREPARE])
    await assert.rejects(f.send(method), { code: SESSION_CODES.BUSY });
  assert.equal(f.creates(), 1);
  held.release();
  assert.ok(opened(await opening));
  assert.ok(opened(await f.send(BATCH_METHODS.OPEN)));
  assert.equal(f.creates(), 1);
  assert.deepEqual(f.rig.calls, ['deposit']);
});

void test('a seller serving another buyer refuses a question as busy and still tells its buyer that nothing is reserved', async (t) => {
  const f = await twoBuyers(t);
  t.after(f.host.close);
  assert.ok(opened(await f.send(BATCH_METHODS.OPEN)));
  f.index();
  const held = f.hold('other');
  const serving = f.send(BATCH_METHODS.PREPARE, OTHER);
  await Promise.race([held.reached, serving]);
  await assert.rejects(f.ask(), { code: PAID_EXECUTION_CODES.BUSY });
  await assert.rejects(f.send(BATCH_METHODS.OPEN), {
    code: SESSION_CODES.BUSY,
  });
  const proof = await f.snapshot();
  assert.ok(opened(proof));
  assert.equal('snapshot' in proof && proof.snapshot.reservedAtomic, '0');
  held.release();
  assert.ok('terms' in (await serving));
});

void test('a seller that stops waits for the opening in progress', async (t) => {
  const f = await twoBuyers(t);
  const held = f.hold('opening');
  const opening = f.send(BATCH_METHODS.OPEN);
  await Promise.race([held.reached, opening]);
  let closed = false;
  const closing = f.host.close().then(() => {
    closed = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closed, false);
  await assert.rejects(f.send(BATCH_METHODS.OPEN, OTHER), {
    code: SESSION_CODES.UNAVAILABLE,
  });
  held.release();
  assert.ok(opened(await opening));
  await closing;
});
