import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { SELLER_LONG_REQUESTS } from '@gyblos/config/batch-session';
import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import type { BatchSellerRegistry } from '@gyblos/payments-upto/batch-session';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  BatchChannelError,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';
import {
  SESSION_BLOCK_KINDS,
  SESSION_BLOCKS,
} from '@gyblos/protocol/session-blocks';

import { batchDeferred } from './support/batch-deferred';
import { batchOfferFixture } from './support/batch-iroh-offer';
import { batchPrepareFixture } from './support/batch-prepare';
import { sessionRig } from './support/batch-session';
import { blockIntent } from './support/session-block-intent';

const OTHER = '56'.repeat(32);
type Rig = Awaited<ReturnType<typeof sessionRig>>;
type Offers = Awaited<ReturnType<typeof batchOfferFixture>>;

const wireId = (index: number) => String(index).padStart(32, '0');

async function sellerWith(
  t: TestContext,
  rig: Rig,
  offers: Offers,
  opened: Promise<boolean> = Promise.resolve(true),
) {
  const entered = batchDeferred<void>();
  const release = batchDeferred<void>();
  t.after(() => release.resolve());
  const creating = batchDeferred<void>();
  const stored = {
    terms: rig.terms,
    snapshot: rig.seller().snapshot(),
    pending: false,
    recoverable: false,
    lastActivity: 0,
  };
  const registry: BatchSellerRegistry = {
    list: async () => [],
    permits: async (peer) => {
      if (peer !== OTHER) return true;
      entered.resolve();
      await release.promise;
      return true;
    },
    backend: (peer) => ({
      inspect: async () =>
        peer === OTHER || stored.snapshot.channelId === '' ? undefined : stored,
      create: async () => {
        creating.resolve();
        await opened;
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
  const terms = { ...rig.terms, buyerNodeId: OTHER, depositAtomic: '10000' };
  const other = await batchOfferFixture(terms, rig.owner, rig.now);
  return {
    host,
    creating: creating.promise,
    async serveAnother() {
      const turn = host.service.exchange(
        parseBatchChannelRequest({
          version: BATCH_CHANNEL.version,
          requestId: wireId(9),
          method: BATCH_METHODS.PREPARE,
          params: { terms, quote: await other.quote(9) },
        }),
        OTHER,
        new AbortController().signal,
      );
      await Promise.race([entered.promise, turn]);
    },
  };
}

void test('a seller serving another buyer still accepts the signature of a delivered answer', async (t) => {
  const f = await batchPrepareFixture();
  t.after(f.close);
  let shared: Awaited<ReturnType<typeof sellerWith>> | undefined;
  let refusals = 0;
  f.intercept(async (...args) => {
    const { method } = args[0];
    if (method === BATCH_METHODS.PREPARE || method === BATCH_METHODS.OPEN)
      return f.service.exchange(...args);
    shared ??= await sellerWith(t, f.rig, f.offers);
    if (method === BATCH_METHODS.APPROVE) await shared.serveAnother();
    try {
      return await shared.host.service.exchange(...args);
    } catch (error) {
      if (error instanceof BatchChannelError) refusals++;
      throw error;
    }
  });
  const answer = await f.buyer
    .execute(await f.offers.quote(1), f.offers.input)
    .catch(() => undefined);
  assert.equal(refusals, 0);
  assert.equal(answer?.text, 'ok!');
  assert.equal(f.rig.buyer.snapshot().cumulativeAtomic, '40');
  assert.equal(f.session.snapshot().cumulativeAtomic, '40');
  assert.equal(f.offers.generations(), 1);
});

void test('answers with nothing to pay count as unpaid work even when the buyer approves them', async (t) => {
  const f = await batchPrepareFixture();
  t.after(f.close);
  let shared: Awaited<ReturnType<typeof sellerWith>> | undefined;
  const refused: string[] = [];
  f.intercept(async (...args) => {
    const { method } = args[0];
    if (method === BATCH_METHODS.OPEN) return f.service.exchange(...args);
    shared ??=
      f.rig.seller().snapshot().channelId === ''
        ? undefined
        : await sellerWith(t, f.rig, f.offers);
    if (!shared) return f.service.exchange(...args);
    try {
      return await shared.host.service.exchange(...args);
    } catch (error) {
      if (error instanceof BatchChannelError) refused.push(error.code);
      throw error;
    }
  });
  f.offers.generate(async () => ({
    text: '',
    finishReason: ENGINE_DONE_REASONS.LENGTH,
    usage: {
      inputTokens: 2,
      outputTokens: 0,
      totalDurationNs: 0,
      loadDurationNs: 0,
      inputDurationNs: 0,
      outputDurationNs: 0,
    },
  }));
  const { maxCuts } = SELLER_LONG_REQUESTS;
  for (let index = 1; index <= maxCuts; index++)
    await f.buyer.execute(await f.offers.quote(index), f.offers.input);
  assert.deepEqual(refused, []);
  assert.equal(f.session.snapshot().cumulativeAtomic, '0');
  await assert.rejects(
    f.buyer.execute(await f.offers.quote(maxCuts + 1), f.offers.input),
  );
  assert.deepEqual(refused, [PAID_EXECUTION_CODES.BUDGET_EXHAUSTED]);
});

void test('a buyer that pays each answer keeps asking the same seller', async (t) => {
  const f = await batchPrepareFixture();
  t.after(f.close);
  let shared: Awaited<ReturnType<typeof sellerWith>> | undefined;
  f.intercept(async (...args) => {
    const { method } = args[0];
    if (method === BATCH_METHODS.PREPARE || method === BATCH_METHODS.OPEN)
      return f.service.exchange(...args);
    shared ??= await sellerWith(t, f.rig, f.offers);
    return shared.host.service.exchange(...args);
  });
  const questions = SELLER_LONG_REQUESTS.maxCuts + 1;
  for (let index = 1; index <= questions; index++)
    await f.buyer.execute(await f.offers.quote(index), f.offers.input);
  assert.equal(f.offers.generations(), questions);
  assert.equal(f.session.snapshot().cumulativeAtomic, String(questions * 40));
});

void test('a seller serving another buyer still accepts the signature of a part sent again', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  const request = rig.request(1);
  await rig.buyer.beginBlocks(request);
  await rig.seller().reserveBlocks(request, rig.terms.buyerNodeId);
  const intent = blockIntent(request, 0, '10');
  await rig.seller().checkpoint(intent);
  const voucher = await rig.buyer.approveBlock(intent, '10');
  const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  const { host, serveAnother } = await sellerWith(t, rig, offers);
  const { signal } = new AbortController();
  await host.service.exchange(
    parseBatchChannelRequest({
      version: BATCH_CHANNEL.version,
      requestId: wireId(1),
      method: BATCH_METHODS.SNAPSHOT,
      params: { channelId: voucher.channelId },
    }),
    rig.terms.buyerNodeId,
    signal,
  );
  await serveAnother();
  const reply = await host.service.resumeBlock!(
    {
      version: SESSION_BLOCKS.version,
      kind: SESSION_BLOCK_KINDS.APPROVAL,
      channelId: voucher.channelId,
      requestId: request.requestId,
      requestDigest: request.requestDigest,
      index: intent.index,
      blockDigest: intent.digest,
      voucher,
    },
    rig.terms.buyerNodeId,
    signal,
  );
  assert.equal(reply.cumulativeAtomic, '10');
  assert.equal(rig.seller().snapshot().cumulativeAtomic, '10');
});

void test('a signature waits for the same buyer and never ends the channel being opened', async (t) => {
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  const opened = batchDeferred<boolean>();
  t.after(() => opened.resolve(true));
  const seller = await sellerWith(t, rig, offers, opened.promise);
  const dispose = t.mock.method(rig.seller(), 'dispose');
  const { signal } = new AbortController();
  const payload = await rig.buyer.open();
  const opening = seller.host.service.exchange(
    parseBatchChannelRequest({
      version: BATCH_CHANNEL.version,
      requestId: wireId(1),
      method: BATCH_METHODS.OPEN,
      params: { terms: rig.terms, quote: await offers.quote(1), payload },
    }),
    rig.terms.buyerNodeId,
    signal,
  );
  await seller.creating;
  const request = rig.request(1);
  await rig.buyer.begin(request);
  const bill = { ...request, chargedAtomic: '10', cumulativeAtomic: '10' };
  const voucher = await rig.buyer.approve(bill, '10');
  await assert.rejects(
    seller.host.service.exchange(
      parseBatchChannelRequest({
        version: BATCH_CHANNEL.version,
        requestId: wireId(2),
        method: BATCH_METHODS.APPROVE,
        params: { bill, voucher },
      }),
      rig.terms.buyerNodeId,
      signal,
    ),
    { code: SESSION_CODES.BUSY },
  );
  opened.resolve(true);
  const reply = await opening;
  assert.ok('snapshot' in reply);
  assert.equal(reply.snapshot.state, SESSION_STATES.OPEN);
  assert.equal(dispose.mock.callCount(), 0);
});
