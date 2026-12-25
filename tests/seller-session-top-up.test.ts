import assert from 'node:assert/strict';
import { test } from 'node:test';

import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import type { BatchSellerRegistry } from '@gyblos/payments-upto/batch-session';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { SessionTopUp } from '@gyblos/protocol/session-top-up';

import { batchDeferred } from './support/batch-deferred';
import { batchOfferFixture } from './support/batch-iroh-offer';
import { sessionRig } from './support/batch-session';
import { within } from './support/test-deadline';

void test('a recharge does not wait for the turn its buyer already has', async (t) => {
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  await rig.open();
  const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  const entered = batchDeferred<void>();
  const release = batchDeferred<void>();
  t.after(() => release.resolve());
  const buyer = rig.terms.buyerNodeId;
  const stored = {
    terms: rig.terms,
    snapshot: rig.seller().snapshot(),
    pending: false,
    recoverable: false,
    lastActivity: 0,
  };
  const seen: [SessionTopUp, string][] = [];
  const registry: BatchSellerRegistry = {
    list: async () => [{ buyerNodeId: buyer, stored }],
    permits: async () => {
      entered.resolve();
      await release.promise;
      return true;
    },
    backend: () => ({
      inspect: async () => stored,
      create: async () => ({
        ...rig.seller(),
        topUp: async (request, peer) => {
          seen.push([request, peer]);
          return '20000';
        },
      }),
    }),
    async dispose() {},
  };
  const host = await startSellerSessionHost({
    registry,
    description: rig.terms,
    owner: rig.terms.owner,
    nodeId: rig.terms.sellerNodeId,
    now: rig.now,
    offers: () => [offers.live],
  });
  const topUp = host.service.topUp;
  assert.ok(topUp);
  const request: SessionTopUp = {
    channelId: stored.snapshot.channelId,
    depositAtomic: '10000',
    amountAtomic: '10000',
    transaction: 'AA==',
  };
  const turn = host.service.exchange(
    parseBatchChannelRequest({
      version: BATCH_CHANNEL.version,
      requestId: '12'.repeat(16),
      method: BATCH_METHODS.PREPARE,
      params: { terms: rig.terms, quote: await offers.quote(1) },
    }),
    buyer,
    new AbortController().signal,
  );
  await within(entered.promise);
  assert.equal(await within(topUp(request, buyer)), '20000');
  await assert.rejects(topUp(request, '56'.repeat(32)), {
    code: SESSION_CODES.UNAVAILABLE,
  });
  release.resolve();
  await turn;
  await host.close();
  await assert.rejects(topUp(request, buyer), {
    code: SESSION_CODES.UNAVAILABLE,
  });
  assert.deepEqual(seen, [[request, buyer]]);
});
