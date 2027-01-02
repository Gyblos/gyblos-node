import assert from 'node:assert/strict';
import { test } from 'node:test';

import { startSellerSessions } from '@gyblos/node/seller-sessions';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { configureBlockEngine } from './support/batch-block-product';
import { batchOfferFixture } from './support/batch-iroh-offer';
import { sessionRig } from './support/batch-session';

for (const settled of [true, false]) {
  void test(
    settled
      ? 'a seller whose own close became final prepares the next channel of the same buyer without waiting for its next check'
      : 'a seller whose own close is not final yet still refuses the next channel of the same buyer as busy',
    async (t) => {
      const rig = await sessionRig({ depositAtomic: '10000' });
      t.after(rig.dispose);
      await rig.open();
      const session = rig.seller();
      const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
      const quote = await offers.quote(1);
      let observations = 0;
      let closed = false;
      const hosted = await startSellerSessions({
        buyerNodeId: rig.terms.buyerNodeId,
        owner: rig.terms.owner,
        nodeId: rig.terms.sellerNodeId,
        description: rig.terms,
        backend: {
          inspect: async () => ({
            terms: rig.terms,
            snapshot: session.snapshot(),
            pending: false,
            recoverable: false,
            lastActivity: 0,
          }),
          create: async () => ({
            ...session,
            snapshot: () =>
              closed
                ? session.snapshot()
                : { ...session.snapshot(), state: SESSION_STATES.CLOSING },
            observeSettlement: async () => {
              observations++;
              if (!settled) return undefined;
              const settlement = await session.close();
              closed = true;
              return settlement;
            },
          }),
        },
        offers: () => [offers.live],
        now: rig.now,
        admit: async () => undefined,
      });
      t.after(hosted.close);
      const terms = { ...rig.terms, expiresAt: rig.terms.expiresAt - 1 };
      const prepared = hosted.service.exchange(
        parseBatchChannelRequest({
          version: BATCH_CHANNEL.version,
          requestId: '12'.repeat(16),
          method: BATCH_METHODS.PREPARE,
          params: { quote, terms },
        }),
        rig.terms.buyerNodeId,
        new AbortController().signal,
      );
      if (settled) assert.deepEqual(await prepared, { terms });
      else await assert.rejects(prepared, { code: SESSION_CODES.BUSY });
      assert.equal(observations, 1);
    },
  );
}

void test('the same buyer can prepare a new signed width only after the previous channel settles', async (t) => {
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  await rig.open();
  const session = rig.seller();
  const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now, 4);
  configureBlockEngine(offers);
  const hosted = await startSellerSessions({
    buyerNodeId: rig.terms.buyerNodeId,
    owner: rig.terms.owner,
    nodeId: rig.terms.sellerNodeId,
    description: rig.terms,
    backend: {
      inspect: async () => ({
        terms: rig.terms,
        snapshot: session.snapshot(),
        pending: false,
        recoverable: false,
        lastActivity: 0,
      }),
      create: async () => session,
    },
    blockWindow: 4,
    offers: () => [offers.live],
    now: rig.now,
  });
  t.after(hosted.close);
  const terms = { ...rig.terms, expiresAt: rig.terms.expiresAt + 1 };
  const prepare = async (next = terms, blockWindow = 4) =>
    hosted.service.exchange(
      parseBatchChannelRequest({
        version: BATCH_CHANNEL.version,
        requestId: '12'.repeat(16),
        method: BATCH_METHODS.PREPARE,
        params: { quote: await offers.quote(1, { blockWindow }), terms: next },
      }),
      rig.terms.buyerNodeId,
      t.signal,
      undefined,
      undefined,
      true,
    );
  await assert.rejects(prepare(rig.terms), { code: SESSION_CODES.BINDING });
  await assert.rejects(prepare());
  await session.close();
  await assert.rejects(prepare(terms, 5), { code: SESSION_CODES.BINDING });
  assert.deepEqual(await prepare(), { terms });
  assert.equal(offers.generations(), 0);
});
