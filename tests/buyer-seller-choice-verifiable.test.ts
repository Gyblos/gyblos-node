import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import type { RoutedModel } from '@gyblos/buyer/model-routes';
import { desktopOpening } from '@gyblos/node/desktop-opening';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { ENGINE_DONE_REASONS, MODEL_IDS } from '@gyblos/protocol/constants';

import { policy, token } from './support/desktop-paid-chat';

async function temporaryHome(t: TestContext) {
  const previous = process.env.GYBLOS_HOME;
  const home = await mkdtemp(join(tmpdir(), 'gyb-choice-'));
  process.env.GYBLOS_HOME = home;
  t.after(async () => {
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
    await rm(home, { recursive: true, force: true });
  });
}

async function ownerBuyer(t: TestContext, paidAuto: boolean) {
  await temporaryHome(t);
  const routes: (RoutedModel | undefined)[] = [];
  const host = await startFreeBuyerHttp(
    async (_input, _signal, _delta, model) => {
      routes.push(model);
      return {
        text: 'ok',
        finishReason: ENGINE_DONE_REASONS.STOP,
        usage: { inputTokens: 1, outputTokens: 1 },
      };
    },
    {
      selection: { modelId: policy.model, variant: null, quantization: null },
      maxTokens: 32,
      sellerChoice: true,
      ...(paidAuto && { paidAuto: true }),
    },
    { port: 0, token, desktopPolicy: policy },
  );
  t.after(host.close);
  const headers = {
    authorization: 'Bearer ' + token,
    'content-type': 'application/json',
  };
  const { policyId } = await (
    await fetch(new URL(BUYER_API.STATUS_PATH, host.url), { headers })
  ).json();
  const choice = (modelId: string) => ({
    modelId,
    variant: null,
    quantization: null,
    owner: policy.payer,
    nodeId: 'a'.repeat(64),
    contextTokens: 2048,
    inputAtomicPerMtok: '30',
    outputAtomicPerMtok: '90',
    expiresAt: Date.now() + 60_000,
  });
  async function send(modelId: string) {
    const intent = randomUUID();
    await desktopOpening(process.env).arm(intent);
    return fetch(new URL(BUYER_API.CHANNEL_CHAT_PATH, host.url), {
      method: 'POST',
      headers: { ...headers, 'if-match': '"' + policyId + '"' },
      body: JSON.stringify({
        [BUYER_API.SELLER_CHOICE_FIELD]: choice(modelId),
        [BUYER_API.OPENING_INTENT_FIELD]: intent,
        model: modelId,
        messages: [{ role: 'user', content: 'test' }],
      }),
    });
  }
  return { routes, send };
}

void test('an owner seller choice pays only a model whose token counts are verifiable', async (t) => {
  const { routes, send } = await ownerBuyer(t, true);
  const refused = await send(MODEL_IDS.GPT_OSS_20B);
  assert.equal(refused.status, 404);
  assert.equal(routes.length, 0);
  assert.equal((await send(policy.model)).status, 200);
  assert.equal(routes.length, 1);
  assert.equal(routes.at(-1)?.sellerChoice?.modelId, policy.model);
});

void test('an owner seller choice for a verifiable model works with Paid Auto off, and the refusal does not depend on it', async (t) => {
  const { routes, send } = await ownerBuyer(t, false);
  assert.equal((await send(MODEL_IDS.QWEN3_0_6B)).status, 200);
  assert.equal(routes.length, 1);
  assert.equal((await send(MODEL_IDS.GPT_OSS_20B)).status, 404);
  assert.equal(routes.length, 1);
});
