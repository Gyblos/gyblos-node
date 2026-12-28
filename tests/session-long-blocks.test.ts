import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { SELLER_LONG_REQUESTS } from '@gyblos/config/batch-session';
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
import {
  ENGINE_DONE_REASONS,
  ENGINE_ERROR_CODES,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';
import { EngineError } from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import {
  SESSION_BLOCK_KINDS,
  SESSION_BLOCKS,
  sessionBlockDigest,
  sessionBlockRequestDigest,
} from '@gyblos/protocol/session-blocks';
import { BatchReadResetError } from '@gyblos/transport-iroh/batch-server';

import { configureBlockEngine } from './support/batch-block-product';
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

void test('a seller that can checkpoint the model admits a long PREPARE outside block mode before the input is known', async (t) => {
  const seller = await directory(true);
  t.after(seller.close);
  assert.ok('terms' in (await seller.exchange(true)));
  assert.equal(seller.permits(), 1);
  assert.ok('terms' in (await seller.exchange(true, true)));
  assert.ok('terms' in (await seller.exchange(false)));
});

void test('a model without certified prefixes still prepares long requests whole', async (t) => {
  const seller = await directory(false);
  t.after(seller.close);
  assert.ok('terms' in (await seller.exchange(true)));
});

async function unpaidAnswer(
  host: Awaited<ReturnType<typeof startSellerSessionHost>>,
  rig: Awaited<ReturnType<typeof sessionRig>>,
  offers: Awaited<ReturnType<typeof batchOfferFixture>>,
  sequence: number,
  input: typeof LONG_INPUT,
) {
  offers.generate(async ({ onText }) => {
    await onText?.('x');
    rig.time(rig.now() + SELLER_LONG_REQUESTS.unpaidBudgetMs / 2);
    throw new EngineError(ENGINE_ERROR_CODES.INVALID_RESPONSE);
  });
  const quote = await offers.quote(sequence);
  const execute = parseBatchChannelRequest({
    version: BATCH_CHANNEL.version,
    requestId: quote.offer.requestId,
    method: BATCH_METHODS.EXECUTE,
    params: buildBatchExecutionRequest(
      rig.seller().snapshot().channelId,
      quote,
      input,
    ),
  });
  await assert.rejects(
    host.service.exchange(
      execute,
      rig.terms.buyerNodeId,
      new AbortController().signal,
      async () => {},
    ),
    { code: PAID_EXECUTION_CODES.ENGINE },
  );
}

void test('long answers published before an invalid engine answer count toward the unpaid budget', async (t) => {
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  const registry: BatchSellerRegistry = {
    list: async () => [],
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
    description: rig.terms,
    owner: rig.terms.owner,
    nodeId: rig.terms.sellerNodeId,
    now: rig.now,
    offers: () => [offers.live],
  });
  t.after(host.close);
  await rig.open();
  for (const sequence of [1, 3])
    await unpaidAnswer(host, rig, offers, sequence, LONG_INPUT);
  const prepare = parseBatchChannelRequest({
    version: BATCH_CHANNEL.version,
    requestId: '78'.repeat(16),
    method: BATCH_METHODS.PREPARE,
    params: {
      terms: rig.terms,
      quote: await offers.quote(2),
      agentLimits: true,
    },
  });
  await assert.rejects(
    host.service.exchange(
      prepare,
      rig.terms.buyerNodeId,
      new AbortController().signal,
    ),
    { code: PAID_EXECUTION_CODES.BUDGET_EXHAUSTED },
  );
});

async function recoveredApproval(t: TestContext, replyLost: boolean) {
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  configureBlockEngine(offers);
  const registry: BatchSellerRegistry = {
    list: async () => [],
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
    description: rig.terms,
    owner: rig.terms.owner,
    nodeId: rig.terms.sellerNodeId,
    now: rig.now,
    offers: () => [offers.live],
  });
  t.after(host.close);
  await rig.open();
  await unpaidAnswer(host, rig, offers, 3, {
    ...LONG_INPUT,
    messages: [{ role: FREE_CHAT_ROLES.USER, content: 'x' }],
  });
  const text = 'aa '.repeat(30);
  offers.generate(async (input) => {
    for (const delta of text) await input.onText?.(delta);
    return {
      text,
      finishReason: ENGINE_DONE_REASONS.STOP,
      usage: {
        inputTokens: 2,
        outputTokens: text.length,
        totalDurationNs: 0,
        loadDurationNs: 0,
        inputDurationNs: 0,
        outputDurationNs: 0,
      },
    };
  });
  const quote = await offers.quote(1, { maxAtomic: '2000', maxTokens: 128 });
  const execution = buildBatchExecutionRequest(
    rig.seller().snapshot().channelId,
    quote,
    {
      ...LONG_INPUT,
      maxTokens: 128,
    },
  );
  const pending = {
    requestId: execution.requestId,
    requestDigest: await sessionBlockRequestDigest(execution),
    maxAtomic: quote.offer.maxAtomic,
  };
  await rig.buyer.beginBlocks(pending);
  let checkpoints = 0;
  const execute = parseBatchChannelRequest({
    version: BATCH_CHANNEL.version,
    requestId: quote.offer.requestId,
    method: BATCH_METHODS.EXECUTE,
    params: execution,
  });
  await assert.rejects(
    host.service.exchange(
      execute,
      rig.terms.buyerNodeId,
      new AbortController().signal,
      undefined,
      async (checkpoint) => {
        checkpoints++;
        const intent = {
          index: checkpoint.index,
          digest: await sessionBlockDigest(checkpoint),
          usage: checkpoint.usage,
          bill: checkpoint.bill,
          terminal: checkpoint.terminal !== null,
        };
        assert.equal(intent.terminal, false);
        const voucher = await rig.buyer.approveBlock(
          intent,
          intent.bill.chargedAtomic,
        );
        assert.ok(voucher);
        rig.time(rig.now() + SELLER_LONG_REQUESTS.unpaidBudgetMs);
        throw new BatchReadResetError();
      },
      true,
    ),
    { code: PAID_EXECUTION_CODES.CANCELLED },
  );
  assert.equal(checkpoints, 1);
  const prepare = async () =>
    host.service.exchange(
      parseBatchChannelRequest({
        version: BATCH_CHANNEL.version,
        requestId: '78'.repeat(16),
        method: BATCH_METHODS.PREPARE,
        params: {
          terms: rig.terms,
          quote: await offers.quote(2),
          agentLimits: true,
        },
      }),
      rig.terms.buyerNodeId,
      new AbortController().signal,
    );
  await assert.rejects(prepare(), {
    code: PAID_EXECUTION_CODES.BUDGET_EXHAUSTED,
  });
  const recovered = await rig.buyer.recoverBlockApproval();
  assert.ok(recovered);
  const resend = async (signal: AbortSignal) =>
    host.service.resumeBlock?.(
      {
        version: SESSION_BLOCKS.version,
        kind: SESSION_BLOCK_KINDS.APPROVAL,
        channelId: execution.channelId,
        requestId: execution.requestId,
        requestDigest: pending.requestDigest,
        index: recovered.intent.index,
        blockDigest: recovered.intent.digest,
        voucher: recovered.voucher,
      },
      rig.terms.buyerNodeId,
      signal,
    );
  if (replyLost) {
    const seller = rig.seller();
    const resume = seller.resumeBlock.bind(seller);
    const lost = new AbortController();
    t.mock.method(
      seller,
      'resumeBlock',
      async (...args: Parameters<typeof resume>) => {
        const intent = await resume(...args);
        lost.abort();
        return intent;
      },
    );
    await assert.rejects(resend(lost.signal), {
      code: PAID_EXECUTION_CODES.CANCELLED,
    });
  }
  const ack = await resend(new AbortController().signal);
  assert.equal(ack?.kind, SESSION_BLOCK_KINDS.ACK);
  assert.ok('terms' in (await prepare()));
}

void test('a recovered checkpoint approval reconciles its failed unpaid cut', (t) =>
  recoveredApproval(t, false));

void test('an approval that the seller took before its reply was lost reconciles the cut too', (t) =>
  recoveredApproval(t, true));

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
