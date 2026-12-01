import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { DEVNET, DEVNET_USDC, HTTP_STATUS } from '@gyblos/config';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import { BUYER_API, parseBuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
  MODEL_IDS,
  OFFER_PRICING_KINDS,
} from '@gyblos/protocol/constants';

import { batchDeferred } from './support/batch-deferred';
import { routingQueueFixture } from './support/buyer-routing-queue';
import { reply } from './support/desktop-paid-chat';

const token = 'synthetic-owner-token';
const selection = {
  modelId: MODEL_IDS.QWEN3_0_6B,
  variant: null,
  quantization: null,
};

async function routedHost(
  t: test.TestContext,
  paid: (prompt: string, nodeId: string) => Promise<void>,
) {
  const router = await routingQueueFixture(7000);
  const waiting = batchDeferred<void>();
  const leftWait = batchDeferred<void>();
  const dispatched: string[] = [];
  const host = await startFreeBuyerHttp(
    async (input, signal, _delta, model) => {
      const prompt = String(input.messages[0]?.content);
      const routed = await router.router.execute(
        {
          ...router.ports,
          sellerWait: (value) => {
            model?.sellerWait?.(value);
            (value ? waiting : leftWait).resolve();
          },
          paid: async (winner) => {
            await paid(prompt, winner.nodeId);
            dispatched.push(prompt);
            return prompt;
          },
        },
        signal,
      );
      assert.equal(routed.result, prompt);
      return {
        text: 'Answer',
        usage: { inputTokens: 1, outputTokens: 2 },
        finishReason: ENGINE_DONE_REASONS.STOP,
        execution: OFFER_PRICING_KINDS.PAID,
        payment: reply()[BUYER_API.PAYMENT_FIELD],
      };
    },
    { selection, maxTokens: 10, sellerChoice: true, paidAuto: true },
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
  t.after(async () => {
    await host.close();
    await router.close();
  });
  const status = await fetch(new URL(BUYER_API.STATUS_PATH, host.url), {
    headers: { authorization: 'Bearer ' + token },
  });
  const { policyId } = parseBuyerApiPolicy(await status.json());
  const headers = (queueId: string) => ({
    authorization: 'Bearer ' + token,
    'content-type': 'application/json',
    'if-match': '"' + policyId + '"',
    [BUYER_API.QUEUE_ID_HEADER]: queueId,
  });
  const chat = (prompt: string, queueId = randomUUID()) =>
    fetch(new URL(BUYER_API.CHANNEL_CHAT_PATH, host.url), {
      method: 'POST',
      headers: headers(queueId),
      body: JSON.stringify({
        [BUYER_API.AUTO_FIELD]: true,
        model: selection.modelId,
        messages: [{ role: FREE_CHAT_ROLES.USER, content: prompt }],
        max_tokens: 10,
      }),
    });
  const cancel = async (queueId: string) => {
    const response = await fetch(
      new URL(BUYER_API.CANCEL_QUEUED_PATH, host.url),
      { method: 'POST', headers: headers(queueId) },
    );
    await response.body?.cancel();
    return response.status;
  };
  return { waiting, leftWait, dispatched, chat, cancel };
}

void test('Stop while the real router holds a question behind a busy seller cancels it before any seller call', async (t) => {
  const running = batchDeferred<void>();
  const finish = batchDeferred<void>();
  t.after(() => finish.resolve());
  const host = await routedHost(t, async (prompt) => {
    if (prompt !== 'first') return;
    running.resolve();
    await finish.promise;
  });
  const first = host.chat('first');
  await running.promise;
  const queueId = randomUUID();
  const queued = host.chat('queued', queueId);
  await Promise.race([
    host.waiting.promise,
    queued.then(() => assert.fail('the router never reported the wait')),
  ]);
  assert.equal(await host.cancel(queueId), HTTP_STATUS.noContent);
  await host.leftWait.promise;
  const refused = await queued;
  assert.equal(refused.ok, false);
  await refused.body?.cancel();
  finish.resolve();
  await (await first).body?.cancel();
  assert.deepEqual(host.dispatched, ['first']);
});

void test('after a seller answered busy, the real router retry cannot be cancelled as unsent', async (t) => {
  const busy = batchDeferred<void>();
  const finish = batchDeferred<void>();
  t.after(() => finish.resolve());
  let attempts = 0;
  const host = await routedHost(t, async (_prompt, nodeId) => {
    if (++attempts > 1) return finish.promise;
    busy.resolve();
    throw new UnsentSellerBusyError(nodeId);
  });
  const queueId = randomUUID();
  const retried = host.chat('retried', queueId);
  await busy.promise;
  assert.equal(await host.cancel(queueId), HTTP_STATUS.forbidden);
  assert.equal(attempts, 1);
  finish.resolve();
  const response = await retried;
  assert.equal(response.status, HTTP_STATUS.ok);
  await response.body?.cancel();
  assert.deepEqual(host.dispatched, ['retried']);
});
