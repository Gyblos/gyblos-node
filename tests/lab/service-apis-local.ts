import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import {
  CONTROL_METERING_MODES,
  ENGINE_DONE_REASONS,
  ENGINE_KINDS,
  P2P_ROLES,
} from '@gyblos/protocol/constants';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import { settlementShares } from '@gyblos/protocol/payment-binding';
import {
  sellerReceiptDigestV2,
  signBuyerReceiptV2,
  signSellerReceiptV2,
  type ReceiptV2,
  type SellerReceiptV2,
} from '@gyblos/protocol/receipt-v2';
import {
  TELEMETRY_EVENTS,
  type TelemetryEvent,
} from '@gyblos/protocol/telemetry';
import { TOOL_CALLS_DONE } from '@gyblos/protocol/tools';

import { operatorFetch } from '../support/buyer-http-auth';
import { events, host, MODEL } from '../support/buyer-responses';
import {
  compareServiceEvidence,
  serviceEvidence,
} from '../support/concurrency-load/service-evidence';
import { receiptSigner } from '../support/receipt-fixture';
import { paidBuyerRecord, paidRecord } from '../support/receipt-v2';
import { localEngineEndpoint } from './offer-engines-local';
import { validatorChannel } from './offer-validator-local';

const prompt = 'Say blue.';
const messages = [{ role: 'user', content: prompt }];
const requests = {
  '/v1/chat/completions': { messages, max_tokens: 10 },
  '/v1/responses': { input: prompt, max_output_tokens: 10 },
  '/v1/messages': { messages, max_tokens: 10 },
};

async function usageOverHttp(
  url: string,
  path: string,
  body: object,
  receipts: readonly ReceiptV2[],
) {
  const response = await operatorFetch(new URL(path, url), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...body, model: MODEL, stream: true }),
  });
  assert.equal(response.status, 200);
  const text = await response.text();
  if (path === '/v1/chat/completions') {
    const end = text.indexOf('data: [DONE]');
    assert.ok(end > 0);
    const { usage } = events(text.slice(0, end)).at(-1);
    return {
      input: usage.prompt_tokens,
      output: usage.completion_tokens,
      cached: usage.prompt_tokens_details?.cached_tokens,
    };
  }
  const frames = events(text);
  if (path === '/v1/responses') {
    const last = frames.at(-1);
    const cut =
      receipts.at(-1)!.seller.record.finishReason ===
      ENGINE_DONE_REASONS.LENGTH;
    assert.equal(last.type, cut ? 'response.incomplete' : 'response.completed');
    assert.deepEqual(
      last.response.incomplete_details,
      cut ? { reason: 'max_output_tokens' } : null,
    );
    const { usage } = last.response;
    return {
      input: usage.input_tokens,
      output: usage.output_tokens,
      cached: usage.input_tokens_details?.cached_tokens,
    };
  }
  assert.equal(frames.at(-1).type, 'message_stop');
  const { usage } = frames.at(-2);
  return {
    input: usage.input_tokens + (usage.cache_read_input_tokens ?? 0),
    output: usage.output_tokens,
    cached: usage.cache_read_input_tokens,
  };
}

void test(
  'local API streams agree with engine counts, signed receipts and local settlement',
  { timeout: 175_000 },
  async (t) => {
    const engine = createOpenAiEngine({
      ...(await localEngineEndpoint(t, false)),
      contextTokens: 2048,
      recountable: false,
    });
    const payer = receiptSigner();
    const provider = receiptSigner();
    const { seller, buyer, terms } = await validatorChannel(
      t,
      payer.nodeId,
      provider.nodeId,
    );
    const channelId = buyer.snapshot().channelId;
    const { protocolFeeBps } = terms;
    const fee = (value: string) =>
      BigInt(settlementShares(value, protocolFeeBps).feeAtomic);
    const receipts: ReceiptV2[] = [];
    const local: TelemetryEvent[] = [];
    const seen: FreeExecutionBuildInput[] = [];
    let cached: number | undefined;
    const server = await host(async (onText) => {
      const index = receipts.length + 1;
      const requestId = index.toString(16).padStart(32, '0');
      const requestDigest = index.toString(16).padStart(64, '0');
      const request = { requestId, requestDigest, maxAtomic: '10000' };
      const input = seen.at(-1)!;
      const receivedAt = Date.now();
      let firstTokenMs: number | null = null;
      const elapsed = () => Date.now() - receivedAt;
      const baseAtomic = buyer.snapshot().cumulativeAtomic;
      await buyer.begin(request);
      await seller.reserve(request, terms.buyerNodeId);
      cached = undefined;
      const result = await engine.generate({
        messages: input.messages,
        maxTokens: input.maxTokens,
        signal: t.signal,
        onText: async (text) => {
          firstTokenMs ??= elapsed();
          await onText(text);
        },
        onCachedInput: (count) => {
          cached = count;
        },
      });
      assert.ok(result.text.trim().length > 0);
      assert.ok(result.finishReason !== TOOL_CALLS_DONE);
      const timing = { receivedAt, firstTokenMs, totalMs: elapsed() };
      const { inputTokens, outputTokens } = result.usage;
      const amountAtomic = String(inputTokens + outputTokens);
      const bill = await seller.finish(requestId, amountAtomic);
      const signed = await buyer.approve(bill, amountAtomic);
      await seller.accept(bill, signed, terms.buyerNodeId);
      await buyer.acknowledge(requestId);
      const cumulativeAtomic = buyer.snapshot().cumulativeAtomic;
      const template = paidRecord(provider.nodeId, payer.nodeId);
      const record: SellerReceiptV2 = {
        ...template,
        requestId,
        requestDigest,
        amountAtomic,
        timing,
        feeAtomic: String(fee(cumulativeAtomic) - fee(baseAtomic)),
        engineKind: ENGINE_KINDS.OPENAI,
        metering: CONTROL_METERING_MODES.DECLARED,
        finishReason: result.finishReason,
        usage: { inputTokens, outputTokens, reasoningTokens: null },
        sizes: {
          inputBytes: Buffer.byteLength(prompt),
          inputChars: prompt.length,
          outputBytes: Buffer.byteLength(result.text),
          outputChars: result.text.length,
        },
        channel: {
          channelId,
          payer: terms.buyer,
          baseAtomic,
          cumulativeAtomic,
          protocolFeeBps,
        },
        pricing: {
          ...template.pricing,
          network: terms.network,
          asset: terms.mint,
          prices: {
            inputAtomicPerMtok: '1000000',
            outputAtomicPerMtok: '1000000',
          },
        },
      };
      receipts.push({
        seller: await signSellerReceiptV2(record, provider.sign),
        buyer: await signBuyerReceiptV2(
          paidBuyerRecord(record, await sellerReceiptDigestV2(record)),
          payer.sign,
        ),
      });
      const usage = {
        ...record.usage,
        ...(cached !== undefined && { cachedInputTokens: cached }),
      };
      local.push({
        type: TELEMETRY_EVENTS.COMPLETED,
        role: P2P_ROLES.SELLER,
        requestId,
        sellerNodeId: provider.nodeId,
        buyerNodeId: payer.nodeId,
        at: receivedAt,
        engineKind: record.engineKind,
        selection: record.selection,
        streaming: true,
        usage,
        totalMs: timing.totalMs,
        sizes: record.sizes,
        finishReason: result.finishReason,
      });
      return {
        ...result,
        usage: {
          ...result.usage,
          ...(cached !== undefined && { cachedInputTokens: cached }),
        },
      };
    }, seen);
    t.after(() => server.close());
    for (const [path, body] of Object.entries(requests)) {
      const actual = await usageOverHttp(server.url, path, body, receipts);
      const count = receipts.at(-1)!.seller.record.usage;
      assert.deepEqual(actual, {
        input: count.inputTokens,
        output: count.outputTokens,
        cached,
      });
    }
    assert.equal(receipts.length, 3);
    const deposits = [{ channelId, heldAtomic: terms.depositAtomic }];
    const before = await serviceEvidence({ receipts, deposits });
    const after = await serviceEvidence({
      receipts: [...receipts, ...receipts],
      deposits,
      events: local,
    });
    const comparison = compareServiceEvidence(before, after);
    t.diagnostic(JSON.stringify(comparison));
    assert.equal(comparison.change.requests, 0);
    assert.equal(comparison.change.verifiedAtomic, '0');
    assert.equal(after.summary.requests, 3);
    assert.equal(
      after.summary.verifiedAtomic,
      buyer.snapshot().cumulativeAtomic,
    );
    const settlement = await seller.close();
    assert.equal(settlement.chargedAtomic, after.summary.verifiedAtomic);
    assert.ok(settlement.chargedAtomic && settlement.refundedAtomic);
    assert.equal(
      BigInt(settlement.refundedAtomic) + BigInt(settlement.chargedAtomic),
      BigInt(after.summary.openDepositsAtomic),
    );
    const closed = await serviceEvidence({ receipts, deposits: [] });
    assert.equal(closed.summary.openChannels, 0);
    assert.equal(closed.summary.verifiedAtomic, settlement.chargedAtomic);
  },
);
