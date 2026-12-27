import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { IncomingMessage, request } from 'node:http';
import test from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { questionSent } from '@gyblos/buyer/model-routes';
import { DEVNET, DEVNET_USDC, HTTP_STATUS } from '@gyblos/config';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { MODEL_IDS } from '@gyblos/protocol/constants';

import { batchDeferred } from './support/batch-deferred';
import { reply } from './support/desktop-paid-chat';

const token = 'synthetic-owner-token';
const selection = {
  modelId: MODEL_IDS.QWEN3_0_6B,
  variant: null,
  quantization: null,
};
const scope = {
  network: DEVNET,
  mint: DEVNET_USDC,
  payer: '11111111111111111111111111111111',
};

async function queuedHost(t: test.TestContext) {
  const running = batchDeferred<void>();
  const release = batchDeferred<void>();
  const prompts: string[] = [];
  const keys = await createBuyerApiKeys({
    scope,
    files: { read: async () => undefined, write: async () => {} },
  });
  const key = await keys.create('synthetic key', '100');
  const chats: Array<() => void> = [];
  let started = 0;
  const starts = channel('http.server.request.start');
  const onStart = (event: unknown) => {
    if (
      event &&
      typeof event === 'object' &&
      'request' in event &&
      event.request instanceof IncomingMessage &&
      event.request.url === BUYER_API.CHANNEL_CHAT_PATH
    ) {
      started++;
      chats.splice(0).forEach((resolve) => resolve());
    }
  };
  starts.subscribe(onStart);
  const arrived = (count: number) =>
    new Promise<void>((resolve) => {
      const check = () => (started >= count ? resolve() : chats.push(check));
      check();
    });
  const host = await startFreeBuyerHttp(
    async (input, _signal, _delta, model) => {
      questionSent(model?.dispatch);
      prompts.push(String(input.messages[0]?.content));
      running.resolve();
      await release.promise;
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
      apiKeys: keys,
      desktopPolicy: {
        ...scope,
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
    starts.unsubscribe(onStart);
    release.resolve();
    await host.close();
    await keys.close();
  });
  const status = await fetch(new URL(BUYER_API.STATUS_PATH, host.url), {
    headers: { authorization: 'Bearer ' + token },
  });
  const { policyId } = await status.json();
  const headers = (queueId: string) => ({
    authorization: 'Bearer ' + token,
    'content-type': 'application/json',
    'if-match': '"' + policyId + '"',
    [BUYER_API.QUEUE_ID_HEADER]: queueId,
  });
  const body = (prompt: string) =>
    JSON.stringify({
      [BUYER_API.AUTO_FIELD]: true,
      model: selection.modelId,
      messages: [{ role: 'user', content: prompt }],
      max_tokens: 10,
    });
  const chat = (prompt: string, queueId = randomUUID()) =>
    fetch(new URL(BUYER_API.CHANNEL_CHAT_PATH, host.url), {
      method: 'POST',
      headers: headers(queueId),
      body: body(prompt),
    });
  const open = (queueId: string) =>
    request(new URL(BUYER_API.CHANNEL_CHAT_PATH, host.url), {
      method: 'POST',
      headers: headers(queueId),
    });
  const cancel = (queueId: string, init: RequestInit = {}) =>
    fetch(new URL(BUYER_API.CANCEL_QUEUED_PATH, host.url), {
      method: 'POST',
      ...init,
      headers: { ...headers(queueId), ...init.headers },
    }).then(async (response) => {
      await response.body?.cancel();
      return response.status;
    });
  return {
    status,
    key: key.secret,
    running,
    arrived,
    body,
    open,
    release,
    prompts,
    chat,
    cancel,
  };
}

void test('only the owner can cancel its own queued question, before dispatch and once', async (t) => {
  const host = await queuedHost(t);
  assert.equal(
    host.status.headers.get(BUYER_API.CANCEL_QUEUED_HEADER),
    BUYER_API.CANCEL_QUEUED_PATH,
  );
  const first = host.chat('first');
  await host.running.promise;
  const queueId = randomUUID();
  const queued = host.chat('queued', queueId);
  await host.arrived(2);
  assert.equal(
    await host.cancel(queueId, {
      headers: { authorization: 'Bearer ' + host.key },
    }),
    HTTP_STATUS.forbidden,
  );
  assert.equal(
    await host.cancel(queueId, {
      headers: { origin: 'https://example.com' },
    }),
    HTTP_STATUS.forbidden,
  );
  assert.equal(
    await host.cancel(queueId, { headers: { 'if-match': '"stale"' } }),
    HTTP_STATUS.forbidden,
  );
  assert.equal(
    await host.cancel(queueId, { body: 'not empty' }),
    HTTP_STATUS.forbidden,
  );
  assert.equal(await host.cancel(randomUUID()), HTTP_STATUS.forbidden);
  assert.equal(await host.cancel(queueId), HTTP_STATUS.noContent);
  assert.equal(await host.cancel(queueId), HTTP_STATUS.forbidden);
  const refused = await queued;
  assert.equal(refused.ok, false);
  await refused.body?.cancel();
  host.release.resolve();
  assert.equal((await first).status, HTTP_STATUS.ok);
  assert.deepEqual(host.prompts, ['first']);
});

void test('a question that reached execution cannot be cancelled as unsent', async (t) => {
  const host = await queuedHost(t);
  const queueId = randomUUID();
  const running = host.chat('running', queueId);
  await host.running.promise;
  assert.equal(await host.cancel(queueId), HTTP_STATUS.forbidden);
  host.release.resolve();
  const response = await running;
  assert.equal(response.status, HTTP_STATUS.ok);
  await response.body?.cancel();
  assert.deepEqual(host.prompts, ['running']);
});

void test('a queue id already waiting cannot be reused by a second request', async (t) => {
  const host = await queuedHost(t);
  const first = host.chat('first');
  await host.running.promise;
  const queueId = randomUUID();
  const queued = host.chat('queued', queueId);
  await host.arrived(2);
  assert.equal(await host.cancel(randomUUID()), HTTP_STATUS.forbidden);
  const duplicate = await host.chat('duplicate', queueId);
  assert.equal(duplicate.status, HTTP_STATUS.badRequest);
  await duplicate.body?.cancel();
  assert.equal(await host.cancel(queueId), HTTP_STATUS.noContent);
  await (await queued).body?.cancel();
  host.release.resolve();
  await (await first).body?.cancel();
  assert.deepEqual(host.prompts, ['first']);
});

void test('a question still sending its body can be cancelled and never executes', async (t) => {
  const host = await queuedHost(t);
  const queueId = randomUUID();
  const json = host.body('late');
  const half = json.length >> 1;
  const sending = host.open(queueId);
  const answered = new Promise<number | undefined>((resolve) => {
    sending.once('response', (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    sending.once('error', () => resolve(undefined));
  });
  sending.write(json.slice(0, half));
  await host.arrived(1);
  assert.equal(await host.cancel(queueId), HTTP_STATUS.noContent);
  sending.end(json.slice(half));
  assert.notEqual(await answered, HTTP_STATUS.ok);
  assert.deepEqual(host.prompts, []);
});
