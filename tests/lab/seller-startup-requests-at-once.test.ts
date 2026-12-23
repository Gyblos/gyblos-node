import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { Endpoint, EndpointAddr, EndpointId, RelayMode } from '@number0/iroh';
import { generateKeyPairSigner } from '@solana/kit';

import { connectBuyerControl } from '@gyblos/buyer/control';
import { DEVNET, DEVNET_USDC, LOCALHOST } from '@gyblos/config';
import { MODEL } from '@gyblos/engine-ollama/model';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';
import { listReceipts } from '@gyblos/node/receipts';
import { loadRole } from '@gyblos/node/roles';
import {
  CONTROL_CODES,
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
  MODEL_IDS,
  OFFER_PRICING_KINDS,
  P2P_ROLES,
  PUBLIC_RECORD_KINDS,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import type { EngineResult } from '@gyblos/protocol/engine';
import { buildFreeExecutionRequest } from '@gyblos/protocol/free-execution';
import { verifyPublicV2 } from '@gyblos/protocol/public-v2';
import { createFreeExecutionClient } from '@gyblos/transport-iroh/free-client';

import { batchDeferred } from '../support/batch-deferred';
import { NATIVE_CAPABILITY, waitFor } from '../support/native-runtime';
import { paidAcceptanceMeter } from '../support/paid-acceptance-engine';
import { sessionProductHost } from '../support/session-product-host';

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

async function freeBuyer(
  t: TestContext,
  seller: { nodeId: string; owner: string; directAddresses: string[] },
) {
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
  const { signal } = new AbortController();
  const control = await connectBuyerControl(endpoint, remote, {
    ...seller,
    relayAllowed: () => false,
    now: Date.now,
  });
  t.after(() => control.close());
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
