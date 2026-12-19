// Shared seller routing keeps one foreground turn and preserves financial recovery after pilot removal.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { generateKeyPairSigner } from '@solana/kit';

import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import type { BatchSellerRegistry } from '@gyblos/payments-upto/batch-session';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  buildBatchExecutionRequest,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_CODES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { batchOfferFixture } from './support/batch-iroh-offer';
import { sessionRig } from './support/batch-session';
import { within } from './support/test-deadline';

void test('separate buyers retain one global foreground turn without allocating financial work on PREPARE', async (t) => {
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  const other = await generateKeyPairSigner();
  const terms = {
    ...rig.terms,
    buyer: other.address,
    buyerNodeId: '56'.repeat(32),
  };
  const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  const second = await batchOfferFixture(terms, rig.owner, rig.now);
  const entered = batchDeferred<void>();
  const release = batchDeferred<void>();
  let creates = 0;
  const registry: BatchSellerRegistry = {
    list: async () => [],
    permits: async (peer) => {
      if (peer === rig.terms.buyerNodeId) {
        entered.resolve();
        await release.promise;
      }
      return true;
    },
    backend: () => ({
      inspect: async () => undefined,
      create: async () => {
        creates++;
        return rig.seller();
      },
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
  t.after(host.close);
  const prepare = async (
    current: typeof offers,
    proposed: PaymentSessionTerms,
  ) =>
    parseBatchChannelRequest({
      version: BATCH_CHANNEL.version,
      requestId: '12'.repeat(16),
      method: BATCH_METHODS.PREPARE,
      params: { terms: proposed, quote: await current.quote(1) },
    });
  const signal = new AbortController().signal;
  const pending = host.service.exchange(
    await prepare(offers, rig.terms),
    rig.terms.buyerNodeId,
    signal,
  );
  try {
    await within(entered.promise);
    await assert.rejects(
      host.service.exchange(
        await prepare(second, terms),
        terms.buyerNodeId,
        signal,
      ),
      { code: SESSION_CODES.BUSY },
    );
  } finally {
    release.resolve();
    await pending;
  }
  assert.equal(creates, 0);
  assert.equal(offers.generations(), 0);
  assert.deepEqual(rig.calls, []);
});

void test('an enforcing seller rejects legacy preparation but still accepts recovery of an open channel', async (t) => {
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  await rig.open();
  const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  const registry: BatchSellerRegistry = {
    list: async () => [
      {
        buyerNodeId: rig.terms.buyerNodeId,
        stored: {
          terms: rig.terms,
          snapshot: rig.seller().snapshot(),
          pending: false,
          recoverable: false,
          lastActivity: 0,
        },
      },
    ],
    permits: async () => true,
    backend: () => ({
      inspect: async () => ({
        terms: rig.terms,
        snapshot: rig.seller().snapshot(),
        pending: false,
        recoverable: false,
        lastActivity: 0,
      }),
      create: async () => rig.seller(),
    }),
    async dispose() {},
  };
  const host = await startSellerSessionHost({
    registry,
    requireBuyerAccess: true,
    description: rig.terms,
    owner: rig.terms.owner,
    nodeId: rig.terms.sellerNodeId,
    now: rig.now,
    offers: () => [offers.live],
  });
  t.after(host.close);
  const signal = new AbortController().signal;
  const query = (
    method: typeof BATCH_METHODS.SNAPSHOT | typeof BATCH_METHODS.CLOSE,
  ) =>
    parseBatchChannelRequest({
      version: BATCH_CHANNEL.version,
      requestId: '34'.repeat(16),
      method,
      params: { channelId: rig.seller().snapshot().channelId },
    });
  await assert.doesNotReject(
    host.service.exchange(
      query(BATCH_METHODS.SNAPSHOT),
      rig.terms.buyerNodeId,
      signal,
    ),
  );
  const legacy = await offers.quote(1);
  for (const request of [
    {
      method: BATCH_METHODS.PREPARE,
      params: { terms: rig.terms, quote: legacy },
    },
    {
      method: BATCH_METHODS.OPEN,
      params: { terms: rig.terms, quote: legacy, payload: 'synthetic' },
    },
    {
      method: BATCH_METHODS.EXECUTE,
      params: buildBatchExecutionRequest(
        rig.seller().snapshot().channelId,
        legacy,
        offers.input,
      ),
    },
  ]) {
    await assert.rejects(
      host.service.exchange(
        parseBatchChannelRequest({
          version: BATCH_CHANNEL.version,
          requestId: '32'.repeat(16),
          ...request,
        }),
        rig.terms.buyerNodeId,
        signal,
      ),
      { code: SESSION_CODES.BINDING },
    );
  }
  await assert.doesNotReject(
    host.service.exchange(
      parseBatchChannelRequest({
        version: BATCH_CHANNEL.version,
        requestId: '56'.repeat(16),
        method: BATCH_METHODS.PREPARE,
        params: {
          terms: rig.terms,
          quote: await offers.quote(2, { buyerAccess: true }),
        },
      }),
      rig.terms.buyerNodeId,
      signal,
    ),
  );
  await assert.doesNotReject(
    host.service.exchange(
      query(BATCH_METHODS.CLOSE),
      rig.terms.buyerNodeId,
      signal,
    ),
  );
  assert.deepEqual(rig.calls, ['deposit', 'refund']);
  assert.equal(offers.generations(), 0);
});

void test('the first lost OPEN acknowledgment retains its host until a proved automatic close releases it', async (t) => {
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  const signal = new AbortController().signal;
  const seller = rig.seller();
  const dispose = t.mock.method(seller, 'dispose');
  const open = seller.open.bind(seller);
  t.mock.method(seller, 'open', async (payload: string) => {
    await open(payload);
    throw new Error('synthetic lost acknowledgement');
  });
  let created = false;
  const registry: BatchSellerRegistry = {
    list: async () => [],
    permits: async (_peer, retained) => {
      retained?.([]);
      return true;
    },
    backend: () => ({
      inspect: async () => undefined,
      create: async () => {
        created = true;
        return seller;
      },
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
  t.after(host.close);
  const request = parseBatchChannelRequest({
    version: BATCH_CHANNEL.version,
    requestId: '16'.repeat(16),
    method: BATCH_METHODS.OPEN,
    params: {
      terms: rig.terms,
      quote: await offers.quote(1),
      payload: await rig.buyer.open(),
    },
  });
  await assert.rejects(
    host.service.exchange(request, rig.terms.buyerNodeId, signal),
  );
  assert.equal(created, true);
  assert.equal(dispose.mock.callCount(), 0);
  await seller.close();
  const terms = { ...rig.terms, buyerNodeId: '56'.repeat(32) };
  const next = await batchOfferFixture(terms, rig.owner, rig.now);
  await host.service.exchange(
    parseBatchChannelRequest({
      version: BATCH_CHANNEL.version,
      requestId: '17'.repeat(16),
      method: BATCH_METHODS.PREPARE,
      params: { terms, quote: await next.quote(1) },
    }),
    terms.buyerNodeId,
    signal,
  );
  assert.equal(dispose.mock.callCount(), 1);
});

void test('a seller with long requests off refuses a long PREPARE before touching any session', async (t) => {
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  let permits = 0;
  const registry: BatchSellerRegistry = {
    list: async () => [],
    permits: async () => {
      permits++;
      return true;
    },
    backend: () => ({
      inspect: async () => undefined,
      create: async () => rig.seller(),
    }),
    async dispose() {},
  };
  const host = await startSellerSessionHost({
    registry,
    longRequests: false,
    description: rig.terms,
    owner: rig.terms.owner,
    nodeId: rig.terms.sellerNodeId,
    now: rig.now,
    offers: () => [offers.live],
  });
  t.after(host.close);
  const prepare = async (agentLimits: boolean) =>
    parseBatchChannelRequest({
      version: BATCH_CHANNEL.version,
      requestId: '34'.repeat(16),
      method: BATCH_METHODS.PREPARE,
      params: {
        terms: rig.terms,
        quote: await offers.quote(1),
        ...(agentLimits && { agentLimits: true }),
      },
    });
  const signal = new AbortController().signal;
  await assert.rejects(
    host.service.exchange(await prepare(true), rig.terms.buyerNodeId, signal),
    { code: PAID_EXECUTION_CODES.UNSUPPORTED },
  );
  assert.equal(permits, 0);
  const prepared = await host.service.exchange(
    await prepare(false),
    rig.terms.buyerNodeId,
    signal,
  );
  assert.ok('terms' in prepared);
});
