import assert from 'node:assert/strict';
import test from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { questionSent, type RoutedModel } from '@gyblos/buyer/model-routes';
import { stoppableRests } from '@gyblos/buyer/paid-stop';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import type { SessionState } from '@gyblos/buyer/session-manager';
import { DEVNET, DEVNET_USDC, HTTP_STATUS } from '@gyblos/config';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { ChatController } from '@gyblos/desktop/chat-controller';
import { CHAT_FAILURE } from '@gyblos/desktop/constants';
import { FailedTurn } from '@gyblos/desktop/failed-turn';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { X402Client } from '@gyblos/desktop/x402-client';
import { actionFailure } from '@gyblos/desktop/x402-failure';
import { DESKTOP_X402, X402_ACTION } from '@gyblos/desktop/x402-model';
import { DeclinedEngineFailure } from '@gyblos/node/batch-buyer';
import { bounded } from '@gyblos/node/operation';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { createLocalMeter } from '@gyblos/sdk-analytics/client';

import { batchDeferred } from './support/batch-deferred';
import { renderedText } from './support/desktop-markup';
import { devnetClient } from './support/desktop-network';
import { policy, token } from './support/desktop-paid-chat';

const NODE_ID = 'seller-a';
const QUESTION = 'stopped';
const UNSERVED = "The seller can't serve this request. You were not charged.";
const selection = { modelId: policy.model, variant: null, quantization: null };
const routes = {
  autoRoutes: [{ id: policy.model, modelId: policy.model, maxTokens: 10 }],
  depositAtomic: '10000',
  lifetimeMs: 3_600_000,
};
const nothing = () => {};
const aborted = (signal: AbortSignal) =>
  bounded(new Promise<never>(() => {}), signal);

function ledger() {
  let saved: string | undefined;
  return new X402Budget({
    read: async () => saved,
    write: async (text) => {
      saved = text;
    },
  });
}

async function questionInItsPause(t: test.TestContext) {
  const resting = batchDeferred<void>();
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const answer = async (
    _input: unknown,
    signal: AbortSignal,
    _delta: unknown,
    model?: RoutedModel,
  ): Promise<never> => {
    questionSent(model?.dispatch);
    const { rest } = stoppableRests(
      state,
      signal,
      async (_id, stopped) => {
        resting.resolve();
        return aborted(stopped);
      },
      model?.dispatch,
    );
    await rest(NODE_ID, false);
    throw new DeclinedEngineFailure(NODE_ID);
  };
  const host = await startFreeBuyerHttp(
    answer,
    { selection, maxTokens: 10, sellerChoice: true, paidAuto: true },
    {
      port: 0,
      token,
      classify: classifyPaidError,
      stream: answer,
      desktopPolicy: {
        network: DEVNET,
        mint: DEVNET_USDC,
        payer: '11111111111111111111111111111111',
        maxAtomic: '100',
        paidAuto: true,
        ...routes,
      },
    },
  );
  const budget = ledger();
  const meter = createLocalMeter({
    enabled: () => true,
    now: Date.now,
    save: async () => {},
  });
  const client = new X402Client(
    budget,
    fetch,
    SOLANA_NETWORKS.DEVNET,
    undefined,
    undefined,
    meter,
  );
  t.after(async () => {
    await client.close();
    await host.close();
  });
  await client.connect(host.url, token);
  await client.authorize('1000');
  return { resting, budget, client, meter };
}

function stoppedTurn(error: unknown) {
  const result = actionFailure(X402_ACTION.SEND, false, error);
  const chat = new ChatController('chat');
  assert.ok(chat.startPayment('q', { id: 'm', name: 'm', free: false }, 'cut'));
  chat.stopBuyer('chat', 'cut');
  chat.failPayment(
    'chat',
    'cut',
    result.error ?? 'failed',
    result.failureReason,
  );
  return renderedText(FailedTurn, {
    message: chat.getSnapshot().sessions[0]!.messages.at(-1)!,
    separateDraft: false,
    onConnections: nothing,
    onSellers: nothing,
    onEdit: nothing,
    onSettings: nothing,
  });
}

for (const onDelta of [undefined, nothing])
  void test(`Stop in the app during a pause says that nothing was charged${onDelta ? ', also when the answer comes in parts' : ''}`, async (t) => {
    const { resting, budget, client, meter } = await questionInItsPause(t);
    const sent = client.send(QUESTION, 'asked', onDelta, BUYER_API.AUTO);
    await resting.promise;
    assert.equal(client.stop(QUESTION), true);
    const error = await sent.catch((failure: unknown) => failure);
    assert.ok(error instanceof Error && 'code' in error);
    assert.equal(error.code, CHAT_FAILURE.UNSERVED);
    assert.equal(stoppedTurn(error)[0], UNSERVED);
    assert.equal((await budget.summary()).blocked, false);
    assert.equal(meter.snapshot().cancelled, 1);
    assert.equal(meter.snapshot().failed, 0);
  });

void test('Stop in the app does not wait without a limit for a buyer that never sends the end of the question', async (t) => {
  const budget = ledger();
  const limit = new AbortController();
  const asked = batchDeferred<void>();
  const limited = batchDeferred<void>();
  const client = devnetClient(budget, async (url, options) => {
    if (options?.method !== 'POST')
      return Response.json(
        { ...policy, paidAuto: true, ...routes },
        {
          headers: {
            [BUYER_API.CANCEL_QUEUED_HEADER]: BUYER_API.CANCEL_QUEUED_PATH,
          },
        },
      );
    if (String(url).endsWith(BUYER_API.CANCEL_QUEUED_PATH))
      return new Response(null, { status: HTTP_STATUS.accepted });
    asked.resolve();
    assert.ok(options.signal);
    return aborted(options.signal);
  });
  await client.connect(
    'http://127.0.0.1:8090/v1/chat/completions',
    token,
    true,
  );
  await client.authorize('1000');
  const { timeout } = AbortSignal;
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    if (ms !== DESKTOP_X402.STOPPED_MS) return timeout.call(AbortSignal, ms);
    setImmediate(limited.resolve);
    return limit.signal;
  });
  const sent = client.send(QUESTION, 'asked', undefined, BUYER_API.AUTO);
  await asked.promise;
  assert.equal(client.stop(QUESTION), true);
  await limited.promise;
  limit.abort();
  await assert.rejects(sent);
  assert.equal((await budget.summary()).blocked, true);
});
