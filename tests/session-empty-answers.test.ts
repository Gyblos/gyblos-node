import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { SELLER_LONG_REQUESTS } from '@gyblos/config/batch-session';
import { recountedMeter } from '@gyblos/node/free-meter';
import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import type { BatchSellerRegistry } from '@gyblos/payments-upto/batch-session';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  buildBatchExecutionRequest,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import type { InferenceBuildInput } from '@gyblos/protocol/inference';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_BLOCK_KINDS,
  SESSION_BLOCKS,
  sessionBlockDigest,
  sessionBlockRequestDigest,
} from '@gyblos/protocol/session-blocks';
import { TOOL_CHOICES } from '@gyblos/protocol/tools';

import { blockTestMeter } from './support/batch-block-product';
import { batchOfferFixture } from './support/batch-iroh-offer';
import { sessionRig } from './support/batch-session';

const ANSWER_MS = 20_000;
const LONG_ANSWER = { maxTokens: 8192, maxAtomic: '70000' };
const { maxCuts, unpaidBudgetMs } = SELLER_LONG_REQUESTS;

async function emptyAnswers(t: TestContext, answerMs = ANSWER_MS) {
  const rig = await sessionRig({ depositAtomic: '100000' });
  t.after(rig.dispose);
  const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  offers.live.meter = recountedMeter({
    ...blockTestMeter,
    output: (text) => text.length + 15,
  });
  offers.live.engine.supportsTools = () => true;
  offers.generate(async () => {
    rig.time(rig.now() + answerMs);
    return {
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
    };
  });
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
  const { buyerNodeId } = rig.terms;
  const { signal } = new AbortController();
  const question = async (sequence: number, input: InferenceBuildInput) => {
    const quote = await offers.quote(
      sequence,
      input.maxTokens === LONG_ANSWER.maxTokens ? LONG_ANSWER : {},
    );
    const params = buildBatchExecutionRequest(
      rig.seller().snapshot().channelId,
      quote,
      input,
    );
    const request = parseBatchChannelRequest({
      version: BATCH_CHANNEL.version,
      requestId: quote.offer.requestId,
      method: BATCH_METHODS.EXECUTE,
      params,
    });
    return { params, request, maxAtomic: quote.offer.maxAtomic };
  };
  const refused = async (sequence: number, input: InferenceBuildInput) =>
    assert.rejects(
      host.service.exchange(
        (await question(sequence, input)).request,
        buyerNodeId,
        signal,
      ),
      { code: PAID_EXECUTION_CODES.BUDGET_EXHAUSTED },
    );
  return { rig, offers, host, buyerNodeId, signal, question, refused };
}

async function cutCalls(t: TestContext, answers: number, answerMs?: number) {
  const { rig, offers, host, buyerNodeId, signal, question, refused } =
    await emptyAnswers(t, answerMs);
  const input = {
    ...offers.input,
    ...(answerMs && { maxTokens: LONG_ANSWER.maxTokens }),
    tools: [{ name: 'write_file', parameters: '{"type":"object"}' }],
    toolChoice: TOOL_CHOICES.AUTO,
  };
  for (let index = 1; index <= answers; index++) {
    const { request } = await question(index, input);
    const reply = await host.service.exchange(request, buyerNodeId, signal);
    assert.ok('bill' in reply);
    assert.equal(reply.bill.chargedAtomic, '0');
    const { requestId, requestDigest, maxAtomic } = reply.bill;
    await rig.buyer.begin({ requestId, requestDigest, maxAtomic });
    const voucher = await rig.buyer.approve(reply.bill, '0');
    await host.service.exchange(
      parseBatchChannelRequest({
        version: BATCH_CHANNEL.version,
        requestId: '78'.repeat(16),
        method: BATCH_METHODS.APPROVE,
        params: { bill: reply.bill, voucher },
      }),
      buyerNodeId,
      signal,
    );
    await rig.buyer.acknowledge(requestId);
    await rig.seller().tick();
  }
  await refused(answers + 1, input);
}

void test('a tool call without text counts its running time as unpaid', async (t) => {
  const answers = unpaidBudgetMs / ANSWER_MS;
  assert.ok(answers > maxCuts);
  await cutCalls(t, answers);
});

void test('a long tool call without text counts toward the unpaid time limit', async (t) => {
  await cutCalls(t, 2, 1.1 * unpaidBudgetMs);
});

void test('sending the signature of an empty block again does not forgive its unpaid work', async (t) => {
  const { rig, offers, host, buyerNodeId, signal, question, refused } =
    await emptyAnswers(t);
  for (let index = 1; index <= maxCuts; index++) {
    const { params, request, maxAtomic } = await question(index, offers.input);
    const pending = {
      requestId: params.requestId,
      requestDigest: await sessionBlockRequestDigest(params),
      maxAtomic,
    };
    await rig.buyer.beginBlocks(pending);
    let resend: (() => Promise<unknown> | undefined) | undefined;
    await host.service.exchange(
      request,
      buyerNodeId,
      signal,
      undefined,
      async (checkpoint, accept) => {
        const intent = {
          index: checkpoint.index,
          digest: await sessionBlockDigest(checkpoint),
          usage: checkpoint.usage,
          bill: checkpoint.bill,
          terminal: checkpoint.terminal !== null,
        };
        assert.equal(intent.bill.chargedAtomic, '0');
        const voucher = await rig.buyer.approveBlock(intent, '0');
        assert.ok(voucher);
        await accept(voucher);
        await rig.buyer.acknowledgeBlock(intent);
        resend = () =>
          host.service.resumeBlock?.(
            {
              version: SESSION_BLOCKS.version,
              kind: SESSION_BLOCK_KINDS.APPROVAL,
              channelId: params.channelId,
              requestId: params.requestId,
              requestDigest: pending.requestDigest,
              index: intent.index,
              blockDigest: intent.digest,
              voucher,
            },
            buyerNodeId,
            signal,
          );
      },
      true,
    );
    assert.ok(resend);
    await resend();
  }
  await refused(maxCuts + 1, offers.input);
});
