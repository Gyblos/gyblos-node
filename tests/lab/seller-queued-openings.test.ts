import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchDeferred } from '../support/batch-deferred';
import { batchOfferFixture } from '../support/batch-iroh-offer';
import { sellerRegistryRig } from '../support/seller-session-registry';

const START = 1_800_000_000_000;
const OTHER = '9'.repeat(64);

async function queuedOpenings(
  t: TestContext,
  { buyers = 2, maxOperations = 4 } = {},
) {
  let time = START;
  const now = () => time;
  const held = batchDeferred<void>();
  t.after(() => held.resolve());
  t.mock.method(Date, 'now', now);
  t.mock.method(globalThis, 'fetch', () =>
    Promise.reject(new Error('External RPC forbidden')),
  );
  const rig = await sellerRegistryRig(buyers, {
    now,
    depositAtomic: '10000',
    buyerCount: buyers,
  });
  t.after(rig.dispose);
  const registry = await rig.open();
  t.after(registry.dispose);
  const { rpc } = rig.options;
  const read = rpc.getBalance.bind(rpc);
  const entered = batchDeferred<void>();
  let reads = 0;
  t.mock.method(rpc, 'getBalance', (owner: Parameters<typeof read>[0]) => ({
    send: async () => {
      reads++;
      entered.resolve();
      await held.promise;
      return read(owner).send();
    },
  }));
  const offers = await Promise.all(
    rig.buyers.map((row) =>
      batchOfferFixture(row.terms, rig.vm.seller, rig.now),
    ),
  );
  const { terms } = rig.buyers[0]!;
  const seller = await startSellerSessionHost({
    registry,
    description: terms,
    owner: terms.owner,
    nodeId: terms.sellerNodeId,
    now,
    maxOperations,
    offers: () => [offers[0]!.live],
  });
  t.after(seller.close);
  const open = async (buyer: number, signal = new AbortController().signal) => {
    const row = rig.buyers[buyer]!;
    return seller.service.exchange(
      parseBatchChannelRequest({
        version: BATCH_CHANNEL.version,
        requestId: 'fe'.repeat(16),
        method: BATCH_METHODS.OPEN,
        params: {
          terms: row.terms,
          quote: await offers[buyer]!.quote(1),
          payload: row.payload,
        },
      }),
      row.terms.buyerNodeId,
      signal,
    );
  };
  const prepare = async (buyer: number) => {
    const { terms: own } = rig.buyers[buyer]!;
    return seller.service.exchange(
      parseBatchChannelRequest({
        version: BATCH_CHANNEL.version,
        requestId: 'fe'.repeat(16),
        method: BATCH_METHODS.PREPARE,
        params: { terms: own, quote: await offers[buyer]!.quote(1) },
      }),
      own.buyerNodeId,
      new AbortController().signal,
    );
  };
  return {
    registry,
    seller,
    open,
    prepare,
    entered: entered.promise,
    release: () => held.resolve(),
    reads: () => reads,
    pass: (ms: number) => (time += ms),
    balance: (buyer: number) => rig.vm.balance(rig.buyers[buyer]!.terms.buyer),
    stored: (buyer: number) =>
      registry.backend(rig.buyers[buyer]!.terms.buyerNodeId).inspect(),
  };
}
const settle = async () => {
  for (let turn = 0; turn < 20; turn++)
    await new Promise((resolve) => setImmediate(resolve));
};
const codeOf = (outcome: PromiseSettledResult<unknown>) =>
  outcome.status === 'rejected' ? outcome.reason.code : outcome.status;

void test('an opening whose quote expires in the queue moves no deposit and keeps no place', async (t) => {
  const f = await queuedOpenings(t);
  const before = await f.balance(1);
  const first = f.open(0);
  await f.entered;
  const second = f.open(1);
  void second.catch(() => {});
  await settle();
  assert.equal(f.reads(), 1);
  f.pass(31_000);
  f.release();
  const [one, two] = await Promise.allSettled([first, second]);
  assert.equal(one.status, 'fulfilled');
  assert.equal(codeOf(two), PAID_EXECUTION_CODES.EXPIRED);
  assert.equal(await f.balance(1), before);
  assert.equal(await f.stored(1), undefined);
  assert.equal(await f.registry.permits(OTHER), true);
});

void test('a buyer that leaves the opening queue moves no deposit and keeps no place', async (t) => {
  const f = await queuedOpenings(t);
  const before = await f.balance(1);
  const first = f.open(0);
  await f.entered;
  const left = new AbortController();
  const second = f.open(1, left.signal);
  void second.catch(() => {});
  await settle();
  left.abort();
  f.release();
  const [one, two] = await Promise.allSettled([first, second]);
  assert.equal(one.status, 'fulfilled');
  assert.equal(two.status, 'rejected');
  assert.equal(await f.balance(1), before);
  assert.equal(await f.stored(1), undefined);
  assert.equal(await f.registry.permits(OTHER), true);
});

void test('shutdown finishes the opening in progress and refuses the queued ones', async (t) => {
  const f = await queuedOpenings(t);
  const before = await f.balance(1);
  const first = f.open(0);
  await f.entered;
  const second = f.open(1);
  void second.catch(() => {});
  await settle();
  let closed = false;
  const closing = f.seller.close().then(() => (closed = true));
  await settle();
  assert.equal(closed, false);
  f.release();
  const [one, two] = await Promise.allSettled([first, second]);
  await closing;
  assert.equal(one.status, 'fulfilled');
  assert.equal(codeOf(two), SESSION_CODES.UNAVAILABLE);
  assert.equal(await f.balance(1), before);
  assert.equal(await f.stored(1), undefined);
});

void test('openings leave half of the operations free for other calls', async (t) => {
  const f = await queuedOpenings(t, { buyers: 3, maxOperations: 2 });
  const before = await f.balance(1);
  const first = f.open(0);
  await f.entered;
  const second = f.open(1);
  void second.catch(() => {});
  await settle();
  const third = await Promise.allSettled([f.prepare(2)]);
  f.release();
  const [one, two] = await Promise.allSettled([first, second]);
  assert.equal(codeOf(third[0]), 'fulfilled');
  assert.equal(one.status, 'fulfilled');
  assert.equal(codeOf(two), SESSION_CODES.BUSY);
  assert.equal(await f.balance(1), before);
  await f.open(1);
  assert.ok(await f.stored(1));
});
