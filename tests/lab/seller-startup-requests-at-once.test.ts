import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { Endpoint, EndpointAddr, EndpointId, RelayMode } from '@number0/iroh';
import { generateKeyPairSigner } from '@solana/kit';

import { connectBuyerControl } from '@gyblos/buyer/control';
import {
  DEVNET,
  DEVNET_USDC,
  LOCALHOST,
  MAINNET,
  MAINNET_USDC,
} from '@gyblos/config';
import { MODEL } from '@gyblos/engine-ollama/model';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';
import { listReceipts } from '@gyblos/node/receipts';
import { loadRole } from '@gyblos/node/roles';
import {
  CONTROL_CODES,
  CONTROL_METERING_MODES,
  ENGINE_DONE_REASONS,
  ENGINE_KINDS,
  FREE_CHAT_ROLES,
  FREE_EXECUTION_CODES,
  MODEL_IDS,
  OFFER_PRICING_KINDS,
  P2P_ROLES,
  PUBLIC_RECORD_KINDS,
  REASONING_LEVELS,
  RECEIPT_OUTCOMES,
} from '@gyblos/protocol/constants';
import type { EngineResult } from '@gyblos/protocol/engine';
import {
  buildFreeExecutionRequest,
  freeExecutionDigest,
} from '@gyblos/protocol/free-execution';
import { verifyPublicV2 } from '@gyblos/protocol/public-v2';
import { verifyReceipt } from '@gyblos/protocol/receipt';
import { createFreeExecutionClient } from '@gyblos/transport-iroh/free-client';

import { batchDeferred } from '../support/batch-deferred';
import { NATIVE_CAPABILITY, waitFor } from '../support/native-runtime';
import { paidAcceptanceMeter } from '../support/paid-acceptance-engine';
import { startVllmSeller, VLLM_QUESTION } from '../support/seller-vllm-iroh';
import { sessionProductHost } from '../support/session-product-host';
import { within } from '../support/test-deadline';

const MAX_TOKENS = 64;
const SETTLE_MS = 20_000;
const ANSWER: EngineResult = {
  text: 'ok',
  finishReason: ENGINE_DONE_REASONS.STOP,
  usage: {
    inputTokens: 5,
    outputTokens: 2,
    totalDurationNs: 0,
    loadDurationNs: 0,
    inputDurationNs: 0,
    outputDurationNs: 0,
  },
};

interface Seller {
  nodeId: string;
  owner: string;
  directAddresses: string[];
}

async function connectFreeBuyer(t: TestContext, seller: Seller) {
  const builder = Endpoint.builder();
  builder.applyMinimal();
  builder.relayMode(RelayMode.disabled());
  builder.bindAddr(`${LOCALHOST}:0`);
  const endpoint = await builder.bind();
  t.after(() => endpoint.close());
  const { address } = await generateKeyPairSigner();
  const remote = new EndpointAddr(
    EndpointId.fromString(seller.nodeId),
    undefined,
    seller.directAddresses,
  );
  const control = await connectBuyerControl(endpoint, remote, {
    ...seller,
    relayAllowed: () => false,
    now: Date.now,
  });
  t.after(() => control.close());
  return { endpoint, remote, control, address };
}

async function freeBuyer(t: TestContext, seller: Seller) {
  const { endpoint, remote, control, address } = await connectFreeBuyer(
    t,
    seller,
  );
  const { signal } = new AbortController();
  return {
    async listed() {
      const record = await verifyPublicV2(await control.getCatalog(signal), {
        ...seller,
        now: Date.now(),
      });
      return (
        record.kind === PUBLIC_RECORD_KINDS.CATALOG && record.models.length
      );
    },
    async ask() {
      await control.getCatalog(signal);
      await control.getPresence(signal);
      const quote = await control.requestOffer(
        {
          buyer: address,
          selection: {
            modelId: MODEL_IDS.QWEN3_0_6B,
            variant: null,
            quantization: MODEL.quantization,
          },
          reasoning: REASONING_LEVELS.OFF,
          maxTokens: MAX_TOKENS,
          maxAtomic: '0',
          priceCeilings: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
          network: DEVNET,
          asset: DEVNET_USDC,
        },
        signal,
      );
      const client = createFreeExecutionClient(endpoint, remote, seller);
      return client.execute(
        buildFreeExecutionRequest(quote, {
          messages: [{ role: FREE_CHAT_ROLES.USER, content: 'question' }],
          maxTokens: MAX_TOKENS,
        }),
        signal,
      );
    },
  };
}

void test(
  'a seller started with max_concurrent_requests = 2 answers two buyers at once, stays listed and refuses a third',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const release = batchDeferred<void>();
    let running = 0;
    const host = await sessionProductHost(
      OFFER_PRICING_KINDS.FREE,
      undefined,
      {
        meter: paidAcceptanceMeter,
        observe: () => {},
        generate: async () => {
          running++;
          await release.promise;
          return ANSWER;
        },
      },
      { maxConcurrentRequests: 2 },
    );
    t.after(async () => {
      release.resolve();
      await host.close();
    });
    const role = await loadRole(P2P_ROLES.SELLER);
    assert.ok(role.role === P2P_ROLES.SELLER);
    const seller = {
      nodeId: role.nodeId,
      owner: role.owner!,
      directAddresses: host.binding.directAddresses(),
    };
    const buyers = await Promise.all(
      Array.from({ length: 3 }, () => freeBuyer(t, seller)),
    );
    const answers = Promise.all(buyers.slice(0, 2).map(({ ask }) => ask()));
    await Promise.race([
      answers,
      waitFor(() => running === 2, SETTLE_MS, 'two answers in progress'),
    ]);
    assert.equal(running, 2);
    assert.equal(await buyers[2]!.listed(), 1);
    await assert.rejects(buyers[2]!.ask(), { code: CONTROL_CODES.BUSY });
    release.resolve();
    assert.equal((await answers).length, 2);
    const saved = () =>
      listReceipts({
        environment: process.env,
        role: P2P_ROLES.SELLER,
        nodeId: role.nodeId,
      }).catch((error: unknown) => {
        assert.ok(error instanceof NodeError);
        assert.equal(error.code, NODE_ERROR_CODES.RECEIPT_STORAGE_UNAVAILABLE);
        return [];
      });
    const until = Date.now() + SETTLE_MS;
    let receipts = await saved();
    while (receipts.length < 2 && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      receipts = await saved();
    }
    assert.equal(receipts.length, 2);
    assert.equal(running, 2);
  },
);

async function streamingBuyer(t: TestContext, seller: Seller) {
  const { endpoint, remote, control, address } = await connectFreeBuyer(
    t,
    seller,
  );
  const { record } = await control.getCatalog();
  assert.ok(record.kind === PUBLIC_RECORD_KINDS.CATALOG);
  assert.equal(record.models.length, 1);
  const [model] = record.models;
  assert.ok(model);
  assert.equal(model.modelId, MODEL_IDS.QWEN3_6_35B_A3B);
  assert.equal(model.contextTokens, 65_536);
  assert.deepEqual(model.reasoning, [REASONING_LEVELS.OFF]);
  const { modelId, variant, quantization } = model;
  const quote = () =>
    control.requestOffer({
      buyer: address,
      selection: { modelId, variant, quantization },
      reasoning: REASONING_LEVELS.OFF,
      maxTokens: MAX_TOKENS,
      maxAtomic: '0',
      priceCeilings: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
      network: MAINNET,
      asset: MAINNET_USDC,
    });
  const request = buildFreeExecutionRequest(await quote(), {
    messages: [{ role: FREE_CHAT_ROLES.USER, content: VLLM_QUESTION }],
    maxTokens: MAX_TOKENS,
  });
  assert.equal(request.quote.offer.model.contextTokens, 65_536);
  assert.equal(
    request.quote.offer.meteringMode,
    CONTROL_METERING_MODES.DECLARED,
  );
  const firstDelta = batchDeferred<void>();
  const deltas: string[] = [];
  const client = createFreeExecutionClient(endpoint, remote, seller, {
    onDelta: async (text) => {
      deltas.push(text);
      firstDelta.resolve();
    },
  });
  return {
    request,
    quote,
    deltas,
    firstDelta: firstDelta.promise,
    execute: async () => {
      try {
        return await client.execute(request);
      } finally {
        await client.settled();
      }
    },
  };
}

for (const upstream of ['Qwen3.6-35B-A3B', 'Qwen/Qwen3.6-35B-A3B'])
  void test(
    `a single-slot vLLM seller streams ${upstream} over Iroh and signs final provider usage`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: 30_000 },
    async (t) => {
      const { seller, engine, node, environment } = await startVllmSeller(
        t,
        upstream,
      );
      const first = await streamingBuyer(t, seller);
      const second = await streamingBuyer(t, seller);
      const answer = first.execute();
      try {
        await within(Promise.race([first.firstDelta, answer]));
        assert.deepEqual(first.deltas, ['first ']);
        await assert.rejects(second.quote(), { code: CONTROL_CODES.BUSY });
        await assert.rejects(second.execute(), {
          code: FREE_EXECUTION_CODES.BUSY,
        });
        assert.deepEqual(second.deltas, []);
        assert.equal(engine.questions().length, 1);
      } finally {
        engine.release();
      }
      const result = await within(answer);
      assert.equal(result.text, 'first second');
      assert.deepEqual(first.deltas, ['first ', 'second']);
      assert.deepEqual(result.usage, { inputTokens: 11, outputTokens: 7 });
      await second.quote();
      assert.ok(engine.seen.some((seen) => seen.url === '/v1/models'));
      for (const seen of engine.seen) {
        assert.equal(seen.authorization, undefined);
        if (seen.url !== '/v1/chat/completions') continue;
        const body: unknown = JSON.parse(seen.body);
        assert.partialDeepStrictEqual(body, {
          model: upstream,
          stream: true,
          stream_options: { include_usage: true },
          chat_template_kwargs: { enable_thinking: false },
        });
      }
      await waitFor(() => node.health().receipts?.saved === 1);
      const saved = await listReceipts({
        environment,
        role: P2P_ROLES.SELLER,
        nodeId: seller.nodeId,
      });
      assert.equal(saved.length, 1);
      const { seller: signed } = await verifyReceipt(saved[0]!.receipt);
      const receipt = signed.record;
      assert.equal(receipt.requestId, first.request.requestId);
      assert.equal(receipt.buyerNodeId, first.request.quote.offer.buyerNodeId);
      assert.equal(receipt.sellerNodeId, seller.nodeId);
      assert.equal(
        receipt.requestDigest,
        await freeExecutionDigest(first.request),
      );
      assert.equal(receipt.streaming, true);
      assert.equal(receipt.engineKind, ENGINE_KINDS.OPENAI);
      assert.equal(receipt.metering, CONTROL_METERING_MODES.DECLARED);
      assert.equal(receipt.outcome, RECEIPT_OUTCOMES.COMPLETED);
      assert.equal(receipt.amountAtomic, '0');
      assert.equal(receipt.feeAtomic, '0');
      assert.deepEqual(receipt.usage, {
        inputTokens: 11,
        outputTokens: 7,
        reasoningTokens: null,
      });
      const stored = JSON.stringify(saved);
      assert.ok(!stored.includes(VLLM_QUESTION));
      assert.ok(!stored.includes(result.text));
      assert.ok(!stored.includes(engine.base));
    },
  );
