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
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';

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
  const inputs: FreeExecutionBuildInput[] = [];
  const host = await startFreeBuyerHttp(
    async (input, _signal, _delta, model) => {
      inputs.push(input);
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
      tools: true,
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
  async function send(modelId: string, fields: Record<string, unknown> = {}) {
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
        ...fields,
      }),
    });
  }
  return { inputs, routes, send };
}

void test('an owner seller choice pays any catalog model on its declared usage, with Paid Auto on', async (t) => {
  const { routes, send } = await ownerBuyer(t, true);
  assert.equal((await send(MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214)).status, 200);
  assert.equal(routes.length, 1);
  assert.equal(
    routes.at(-1)?.sellerChoice?.modelId,
    MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214,
  );
  assert.equal((await send(policy.model)).status, 200);
  assert.equal(routes.length, 2);
});

void test('an owner seller choice pays any catalog model with Paid Auto off too', async (t) => {
  const { routes, send } = await ownerBuyer(t, false);
  assert.equal((await send(MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214)).status, 200);
  assert.equal(routes.length, 1);
  assert.equal((await send(MODEL_IDS.QWEN3_0_6B)).status, 200);
  assert.equal(routes.length, 2);
});

void test('an owner seller choice carries tools to paid execution', async (t) => {
  const { inputs, send } = await ownerBuyer(t, false);
  const response = await send(policy.model, {
    tools: [
      {
        type: 'function',
        function: {
          name: 'get_time',
          parameters: { type: 'object', properties: {} },
        },
      },
    ],
  });
  assert.equal(response.status, 200);
  assert.equal(inputs.at(-1)?.tools?.[0]?.name, 'get_time');
});
