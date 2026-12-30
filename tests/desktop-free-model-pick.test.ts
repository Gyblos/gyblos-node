import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import type { RoutedModel } from '@gyblos/buyer/model-routes';
import { DEVNET, DEVNET_USDC } from '@gyblos/config';
import { ChatController } from '@gyblos/desktop/chat-controller';
import { submitTurn, type SendContext } from '@gyblos/desktop/chat-send';
import { chatSendState } from '@gyblos/desktop/chat-send-state';
import { MESSAGE_STATE } from '@gyblos/desktop/chat-state';
import { MODEL_SOURCE } from '@gyblos/desktop/ui-constants';
import { createX402Handlers } from '@gyblos/desktop/x402-handlers';
import {
  ENGINE_DONE_REASONS,
  MODEL_IDS,
  OFFER_PRICING_KINDS,
} from '@gyblos/protocol/constants';

import { announced, routesFor } from './support/catalog-routes-fixtures';
import { devnetClient } from './support/desktop-network';
import { budget as ledger, policy, token } from './support/desktop-paid-chat';

const PICKED = {
  modelId: MODEL_IDS.GEMMA_4_26B,
  variant: 'it',
  quantization: 'Q4_K_M',
};

function cast<T>(value: unknown): T {
  return value as T;
}

async function app(t: TestContext, maxAtomic: string) {
  const asked: (RoutedModel | undefined)[] = [];
  const answer = async (
    _input: unknown,
    _signal: AbortSignal,
    _delta: unknown,
    model?: RoutedModel,
  ) => {
    asked.push(model);
    return {
      text: 'the answer',
      usage: { inputTokens: 1, outputTokens: 1 },
      finishReason: ENGINE_DONE_REASONS.STOP,
      execution: OFFER_PRICING_KINDS.FREE,
    };
  };
  const listed = await routesFor([announced(PICKED.modelId, PICKED)], 32, true);
  const host = await startFreeBuyerHttp(
    answer,
    {
      selection: { modelId: policy.model, variant: null, quantization: null },
      maxTokens: 32,
      catalogRoutes: { routes: async () => listed },
      ...(maxAtomic !== '0' && { sellerChoice: true }),
    },
    {
      port: 0,
      token,
      desktopPolicy: {
        network: DEVNET,
        mint: DEVNET_USDC,
        payer: policy.payer,
        maxAtomic,
      },
    },
  );
  const budget = ledger();
  const client = devnetClient(budget);
  t.after(async () => {
    await client.close();
    await host.close();
  });
  const frame = {};
  const handle = createX402Handlers(
    client,
    budget,
    { contents: frame, mainFrame: () => frame, destroyed: () => false },
    async () => {},
  );
  await client.connect(host.url, token);
  if (maxAtomic === '0') await client.authorize('0');
  return { asked, budget, client, handle, frame };
}

async function pickAndAsk(t: TestContext, maxAtomic: string) {
  const { asked, budget, client, handle, frame } = await app(t, maxAtomic);
  const chat = new ChatController('chat');
  chat.setDraft('the question');
  const model = {
    id: 'picked',
    name: PICKED.modelId,
    variant: PICKED.variant,
    quantization: PICKED.quantization,
    free: true,
    input: 0,
    output: 0,
    source: MODEL_SOURCE.ANNOUNCED,
  };
  const x402 = cast<NonNullable<SendContext['x402']>>({
    busy: false,
    state: { policy: client.policy(), summary: await budget.summary() },
    run: (input: unknown) =>
      handle({ sender: frame, senderFrame: frame }, [input]),
  });
  const send = chatSendState({
    x402,
    model,
    models: [model],
    funding: null,
    loading: false,
    reasoning: null,
  });
  assert.equal(send.limitNotice, undefined);
  assert.ok(send.x402Ready);
  const none = () => {};
  await submitTurn(
    cast<SendContext>({
      ...send,
      chat,
      session: chat.getSnapshot().sessions[0],
      x402,
      model,
      canSend: true,
      busy: false,
      captureComposer: none,
      followLatest: none,
      refreshFunding: none,
    }),
    false,
  );
  const answer = chat.getSnapshot().sessions[0]?.messages.at(-1);
  assert.equal(answer?.state, MESSAGE_STATE.COMPLETE);
  assert.equal(answer?.text, 'the answer');
  assert.deepEqual(
    asked.map((route) => route?.selection),
    [PICKED],
  );
  const { spentAtomic, blocked } = await budget.summary();
  assert.deepEqual(
    { spentAtomic, blocked },
    { spentAtomic: '0', blocked: false },
  );
  return asked[0];
}

void test('a buyer with free models only sends a question to any free model of the list', async (t) => {
  await pickAndAsk(t, '0');
});

void test('a buyer that may also pay sends a question to any free model of the list, and only for free', async (t) => {
  const route = await pickAndAsk(t, '100');
  assert.equal(route?.freeOnly, true);
  assert.equal(route?.explicitFree, true);
});
