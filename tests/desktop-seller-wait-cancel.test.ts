import assert from 'node:assert/strict';
import test from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { DEVNET, DEVNET_USDC } from '@gyblos/config';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { CHAT_FAILURE } from '@gyblos/desktop/chat-archive-model';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { X402Client } from '@gyblos/desktop/x402-client';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { MODEL_IDS } from '@gyblos/protocol/constants';

import { batchDeferred } from './support/batch-deferred';
import { reply } from './support/desktop-paid-chat';

const token = 'synthetic-local-buyer-token';
const selection = {
  modelId: MODEL_IDS.QWEN3_0_6B,
  variant: null,
  quantization: null,
};

function aborted(signal: AbortSignal, until: Promise<void>) {
  return new Promise<void>((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), {
      once: true,
    });
    void until.then(resolve);
  });
}

async function sellerQueueHost(t: test.TestContext) {
  const waiting = batchDeferred<void>();
  const granted = batchDeferred<void>();
  const dispatching = batchDeferred<void>();
  const finish = batchDeferred<void>();
  const dispatched: string[] = [];
  const host = await startFreeBuyerHttp(
    async (input, signal, _delta, model) => {
      model?.sellerWait?.(true);
      waiting.resolve();
      try {
        await aborted(signal, granted.promise);
      } finally {
        model?.sellerWait?.(false);
      }
      dispatched.push(String(input.messages[0]?.content));
      dispatching.resolve();
      await aborted(signal, finish.promise);
      return {
        text: 'Answer',
        usage: { inputTokens: 1, outputTokens: 2 },
        finishReason: 'stop',
        execution: 'paid',
        payment: reply()[BUYER_API.PAYMENT_FIELD],
      };
    },
    {
      selection,
      maxTokens: 10,
      parallel: 1,
      sellerChoice: true,
      paidAuto: true,
    },
    {
      port: 0,
      token,
      desktopPolicy: {
        network: DEVNET,
        mint: DEVNET_USDC,
        payer: '11111111111111111111111111111111',
        maxAtomic: '100',
        paidAuto: true,
        autoRoutes: [
          { id: selection.modelId, modelId: selection.modelId, maxTokens: 10 },
        ],
        depositAtomic: '10000',
        lifetimeMs: 3600000,
      },
    },
  );
  let saved: string | undefined;
  const budget = new X402Budget({
    read: async () => saved,
    write: async (text) => {
      saved = text;
    },
  });
  const client = new X402Client(budget, fetch, SOLANA_NETWORKS.DEVNET);
  t.after(async () => {
    granted.resolve();
    finish.resolve();
    await client.close();
    await host.close();
  });
  await client.connect(host.url, token);
  await client.authorize('1000');
  return { waiting, granted, dispatching, dispatched, budget, client };
}

void test('Stop while the question waits in the seller queue releases its reservation without dispatch', async (t) => {
  const host = await sellerQueueHost(t);
  const queued = host.client.send(
    'seller-wait',
    'queued',
    undefined,
    BUYER_API.AUTO,
  );
  await host.waiting.promise;
  assert.equal(host.client.stop('seller-wait'), true);
  await assert.rejects(queued, { code: CHAT_FAILURE.NOT_SENT });
  assert.equal((await host.budget.summary()).blocked, false);
  assert.deepEqual(host.dispatched, []);
});

void test('Stop after the seller queue granted the question keeps the payment review', async (t) => {
  const host = await sellerQueueHost(t);
  const sent = host.client.send('granted', 'sent', undefined, BUYER_API.AUTO);
  await host.waiting.promise;
  host.granted.resolve();
  await host.dispatching.promise;
  assert.equal(host.client.stop('granted'), true);
  await assert.rejects(sent);
  assert.deepEqual(host.dispatched, ['sent']);
  assert.equal((await host.budget.summary()).blocked, true);
});
