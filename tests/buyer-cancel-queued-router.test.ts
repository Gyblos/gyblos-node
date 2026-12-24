import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { freeAttemptSending } from '@gyblos/buyer/session-startup-ports';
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
import { cliE2eUntil } from './support/cli-e2e-wait';
import { reply } from './support/desktop-paid-chat';

const token = 'synthetic-owner-token';
const selection = {
  modelId: MODEL_IDS.QWEN3_0_6B,
  variant: null,
  quantization: null,
};

async function routedHost(
  t: test.TestContext,
  paid: (prompt: string, nodeId: string, sent: () => void) => Promise<void>,
) {
  const router = await routingQueueFixture(7000);
  const dispatched: string[] = [];
  const host = await startFreeBuyerHttp(
    async (input, signal, _delta, model) => {
      const prompt = String(input.messages[0]?.content);
      const routed = await router.router.execute(
        {
          ...router.ports,
          paid: async (winner) => {
            await paid(prompt, winner.nodeId, freeAttemptSending(model));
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
  return { active: router.router.activeRequests, dispatched, chat, cancel };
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
  await cliE2eUntil(
    async () => host.active() === 2 || undefined,
    () => undefined,
    'the second question reaches the router',
  );
  await setImmediate();
  assert.equal(await host.cancel(queueId), HTTP_STATUS.noContent);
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
  const host = await routedHost(t, async (_prompt, nodeId, sent) => {
    if (++attempts > 1) return finish.promise;
    sent();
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

const STEP = {
  REFUSED: 'a refused connection',
  BUSY: 'a busy answer',
} as const;
for (const [steps, unsent] of [
  [[STEP.REFUSED], true],
  [[STEP.REFUSED, STEP.REFUSED], true],
  [[STEP.REFUSED, STEP.BUSY], false],
  [[STEP.BUSY, STEP.REFUSED], false],
  [[STEP.REFUSED, STEP.BUSY, STEP.REFUSED], false],
] as const)
  void test(`Stop after ${steps.join(', then ')} ${unsent ? 'proves the question was never sent' : 'keeps the doubt'}`, async (t) => {
    const reached = batchDeferred<void>();
    let attempts = 0;
    const host = await routedHost(t, async (_prompt, nodeId, sent) => {
      const step = steps[attempts++];
      if (!step) return;
      if (step === STEP.BUSY) sent();
      if (attempts === steps.length) reached.resolve();
      throw new UnsentSellerBusyError(nodeId, true, step === STEP.REFUSED);
    });
    const queueId = randomUUID();
    const asked = host.chat('asked', queueId);
    await reached.promise;
    await setImmediate();
    assert.equal(
      await host.cancel(queueId),
      unsent ? HTTP_STATUS.noContent : HTTP_STATUS.forbidden,
    );
    await (await asked).body?.cancel();
    assert.equal(host.dispatched.length, unsent ? 0 : 1);
    assert.equal(attempts, steps.length + (unsent ? 0 : 1));
  });

void test('Stop while a channel opens proves the question was never sent, and Stop once it is written does not', async (t) => {
  for (const written of [false, true]) {
    const opening = batchDeferred<void>();
    const finish = batchDeferred<void>();
    t.after(() => finish.resolve());
    const host = await routedHost(t, async (_prompt, _nodeId, sent) => {
      if (written) sent();
      opening.resolve();
      await finish.promise;
    });
    const queueId = randomUUID();
    const asked = host.chat('asked', queueId);
    await opening.promise;
    assert.equal(
      await host.cancel(queueId),
      written ? HTTP_STATUS.forbidden : HTTP_STATUS.noContent,
    );
    finish.resolve();
    await (await asked).body?.cancel();
  }
});
