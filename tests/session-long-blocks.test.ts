import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createSellerBatchSession } from '@gyblos/node/batch-seller';
import type { LiveSellerOffer } from '@gyblos/node/seller-offer-set';
import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import type { BatchSellerRegistry } from '@gyblos/payments-upto/batch-session';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  buildBatchExecutionRequest,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { batchOfferFixture } from './support/batch-iroh-offer';
import { sessionRig } from './support/batch-session';

const LONG_INPUT = {
  messages: [{ role: FREE_CHAT_ROLES.USER, content: 'x'.repeat(70 * 1024) }],
  maxTokens: 10,
};

function checkpointing(live: LiveSellerOffer): LiveSellerOffer {
  return {
    ...live,
    meter: {
      ...live.meter,
      stablePrefix: () => ({ characters: 0, tokens: 0 }),
    },
  };
}

async function directory(blocks: boolean) {
  const rig = await sessionRig({ depositAtomic: '10000' });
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
    description: rig.terms,
    owner: rig.terms.owner,
    nodeId: rig.terms.sellerNodeId,
    now: rig.now,
    offers: () => [blocks ? checkpointing(offers.live) : offers.live],
  });
  const prepare = async (agentLimits: boolean) =>
    parseBatchChannelRequest({
      version: BATCH_CHANNEL.version,
      requestId: '56'.repeat(16),
      method: BATCH_METHODS.PREPARE,
      params: {
        terms: rig.terms,
        quote: await offers.quote(1),
        ...(agentLimits && { agentLimits: true }),
      },
    });
  const exchange = async (agentLimits: boolean, blockMode?: boolean) =>
    host.service.exchange(
      await prepare(agentLimits),
      rig.terms.buyerNodeId,
      new AbortController().signal,
      undefined,
      undefined,
      blockMode,
    );
  return {
    exchange,
    permits: () => permits,
    async close() {
      await host.close();
      await rig.dispose();
    },
  };
}

void test('a seller that can checkpoint the model refuses a long PREPARE outside block mode before any permit', async (t) => {
  const seller = await directory(true);
  t.after(seller.close);
  await assert.rejects(seller.exchange(true), {
    code: PAID_EXECUTION_CODES.UNSUPPORTED,
  });
  assert.equal(seller.permits(), 0);
  assert.ok('terms' in (await seller.exchange(true, true)));
  assert.ok('terms' in (await seller.exchange(false)));
});

void test('a model without certified prefixes still prepares long requests whole', async (t) => {
  const seller = await directory(false);
  t.after(seller.close);
  assert.ok('terms' in (await seller.exchange(true)));
});

void test('a long EXECUTE outside block mode never reaches the engine when the model can checkpoint', async (t) => {
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  const service = createSellerBatchSession({
    session: rig.seller(),
    terms: rig.terms,
    offers: () => [checkpointing(offers.live)],
    now: rig.now,
  });
  await rig.open();
  const quote = await offers.quote(1);
  const request = parseBatchChannelRequest({
    version: BATCH_CHANNEL.version,
    requestId: quote.offer.requestId,
    method: BATCH_METHODS.EXECUTE,
    params: buildBatchExecutionRequest(
      rig.seller().snapshot().channelId,
      quote,
      LONG_INPUT,
    ),
  });
  await assert.rejects(
    service.exchange(
      request,
      rig.terms.buyerNodeId,
      new AbortController().signal,
    ),
    { code: PAID_EXECUTION_CODES.UNSUPPORTED },
  );
  assert.equal(offers.generations(), 0);
});
