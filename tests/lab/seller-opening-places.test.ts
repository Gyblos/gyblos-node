import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchDeferred } from '../support/batch-deferred';
import { batchOfferFixture } from '../support/batch-iroh-offer';
import { sellerRegistryRig } from '../support/seller-session-registry';

const START = 1_800_000_000_000;
const REACH_MS = 5_000;

async function heldOpenings(
  t: TestContext,
  { buyers = 2, maxOperations = 4 } = {},
) {
  const now = () => START;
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
  let reads = 0;
  t.mock.method(rpc, 'getBalance', (owner: Parameters<typeof read>[0]) => ({
    send: async () => {
      reads++;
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
  const open = async (buyer: number) => {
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
      new AbortController().signal,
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
    open,
    prepare,
    release: () => held.resolve(),
    async reached(count: number) {
      const deadline = performance.now() + REACH_MS;
      while (reads < count) {
        assert.ok(performance.now() < deadline, 'an opening never started');
        await new Promise((resolve) => setImmediate(resolve));
      }
    },
    balance: (buyer: number) => rig.vm.balance(rig.buyers[buyer]!.terms.buyer),
    stored: (buyer: number) =>
      registry.backend(rig.buyers[buyer]!.terms.buyerNodeId).inspect(),
  };
}
const codeOf = (outcome: PromiseSettledResult<unknown>) =>
  outcome.status === 'rejected' ? outcome.reason.code : outcome.status;

void test('openings leave half of the operations free for other calls', async (t) => {
  const f = await heldOpenings(t, { buyers: 3, maxOperations: 2 });
  const before = await f.balance(1);
  const first = f.open(0);
  await f.reached(1);
  const [two] = await Promise.allSettled([f.open(1)]);
  const third = await Promise.allSettled([f.prepare(2)]);
  f.release();
  const [one] = await Promise.allSettled([first]);
  assert.equal(codeOf(third[0]), 'fulfilled');
  assert.equal(one.status, 'fulfilled');
  assert.equal(codeOf(two), SESSION_CODES.BUSY);
  assert.equal(await f.balance(1), before);
  await f.open(1);
  assert.ok(await f.stored(1));
});

void test('openings of different buyers run at the same time up to half of the operations', async (t) => {
  const f = await heldOpenings(t, { buyers: 3, maxOperations: 4 });
  const before = await f.balance(2);
  const running = [f.open(0), f.open(1)];
  await f.reached(2);
  const [refused] = await Promise.allSettled([f.open(2)]);
  assert.equal(codeOf(refused), SESSION_CODES.BUSY);
  assert.equal(await f.balance(2), before);
  assert.equal(await f.stored(2), undefined);
  f.release();
  await Promise.all(running);
  for (const buyer of [0, 1]) assert.ok(await f.stored(buyer));
  await f.open(2);
  assert.ok(await f.stored(2));
});
