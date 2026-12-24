import assert from 'node:assert/strict';
import test from 'node:test';

import { FIELD_USES, REQUEST_FIELDS } from '@gyblos/buyer/chat-fields';
import { FREE_BUYER_CODES, PAID_BUYER } from '@gyblos/buyer/constants';
import { parseFreeChat } from '@gyblos/buyer/free-chat';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import type { ChatResult } from '@gyblos/buyer/free-sse';
import { SESSION_VERDICTS } from '@gyblos/node/constants';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';

import { OPERATOR_TOKEN, operatorFetch } from './support/buyer-http-auth';

const SELECTION = { modelId: 'synthetic', variant: null, quantization: null };
const ASK = [{ role: 'user', content: 'hi' }];
const USAGE = { inputTokens: 7, outputTokens: 9 };
const EXPECTED_USAGE = {
  prompt_tokens: USAGE.inputTokens,
  completion_tokens: USAGE.outputTokens,
  total_tokens: USAGE.inputTokens + USAGE.outputTokens,
};
const RESULT: ChatResult = {
  text: 'ok',
  usage: USAGE,
  finishReason: ENGINE_DONE_REASONS.STOP,
};
const readChunks = async (response: { text(): Promise<string> }) =>
  (await response.text())
    .split('\n\n')
    .filter((block) => block.includes('data: {'))
    .map((block) => JSON.parse(block.slice(block.indexOf('data: ') + 6)));

void test('the OpenRouter compatibility contract is exactly the owned accept-and-ignore list', () => {
  assert.deepEqual(
    [
      'provider',
      'route',
      'transforms',
      'usage',
      'debug',
      'top_k',
      'min_p',
      'top_a',
      'repetition_penalty',
      'verbosity',
      'prediction',
    ].filter((field) => {
      const use = REQUEST_FIELDS[field]?.chat?.use;
      return use !== FIELD_USES.NO_EFFECT && use !== FIELD_USES.NOT_APPLIED;
    }),
    [],
  );
});

void test('an unlisted router-style field is still refused', () => {
  assert.throws(
    () =>
      parseFreeChat(
        {
          model: 'synthetic',
          messages: ASK,
          openrouter_provider: { sort: 'price' },
        },
        SELECTION,
        10,
      ),
    /FREE_BUYER_INVALID_REQUEST/,
  );
});

void test('messages and responses refuse provider and usage', async () => {
  const server = await startFreeBuyerHttp(
    async () => RESULT,
    { selection: SELECTION, maxTokens: 10 },
    { port: 0, token: OPERATOR_TOKEN },
  );
  try {
    const root = server.url.replace(/\/v1\/chat\/completions$/, '');
    const post = (path: string, body: unknown) =>
      operatorFetch(`${root}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const messages = {
      model: 'synthetic',
      max_tokens: 5,
      messages: ASK,
    };
    const responses = {
      model: 'synthetic',
      input: 'hi',
    };
    assert.equal((await post('/v1/messages', messages)).status, 200);
    assert.equal((await post('/v1/responses', responses)).status, 200);
    assert.equal(
      (
        await post('/v1/chat/completions', {
          model: 'synthetic',
          messages: ASK,
          provider: { sort: 'price' },
        })
      ).status,
      200,
    );
    for (const field of ['provider', 'usage'] as const) {
      const extra =
        field === 'provider' ? { sort: 'price' } : { include: true };
      const refusedMessages = await post('/v1/messages', {
        ...messages,
        [field]: extra,
      });
      assert.equal(refusedMessages.status, 400);
      const messagesError = (await refusedMessages.json()).error;
      assert.equal(messagesError.code, FREE_BUYER_CODES.INVALID);
      assert.equal(messagesError.param, field);
      const refusedResponses = await post('/v1/responses', {
        ...responses,
        [field]: extra,
      });
      assert.equal(refusedResponses.status, 400);
      const responsesError = (await refusedResponses.json()).error;
      assert.equal(responsesError.code, FREE_BUYER_CODES.INVALID);
      assert.equal(responsesError.param, field);
    }
  } finally {
    await server.close();
  }
});

void test('the usage compatibility field never changes token usage or adds cost', async () => {
  const server = await startFreeBuyerHttp(
    async () => RESULT,
    { selection: SELECTION, maxTokens: 10 },
    {
      port: 0,
      token: OPERATOR_TOKEN,
      stream: async (_input, _signal, onDelta) => {
        await onDelta('ok');
        return RESULT;
      },
    },
  );
  try {
    const readUsage = async (usage?: unknown) => {
      const response = await operatorFetch(server.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'synthetic',
          messages: ASK,
          ...(usage === undefined ? {} : { usage }),
        }),
      });
      assert.equal(response.status, 200);
      return (await response.json()).usage;
    };
    assert.deepEqual(await readUsage(), EXPECTED_USAGE);
    assert.deepEqual(await readUsage({ include: false }), EXPECTED_USAGE);
    assert.deepEqual(await readUsage({ include: true }), EXPECTED_USAGE);

    const readStreamUsage = async (usage?: unknown) => {
      const response = await operatorFetch(server.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'synthetic',
          messages: ASK,
          stream: true,
          ...(usage === undefined ? {} : { usage }),
        }),
      });
      assert.equal(response.status, 200);
      return (await readChunks(response)).at(-1).usage;
    };
    assert.deepEqual(await readStreamUsage(), EXPECTED_USAGE);
    assert.deepEqual(await readStreamUsage({ include: false }), EXPECTED_USAGE);
    assert.deepEqual(await readStreamUsage({ include: true }), EXPECTED_USAGE);
  } finally {
    await server.close();
  }
});

void test('a priced answer carries Gyblos payment details rather than usage cost', async () => {
  const payment = {
    verdict: SESSION_VERDICTS.APPROVED,
    maxAtomic: '10',
    expectedAtomic: '9',
    chargedAtomic: '9',
    sellerAtomic: '8',
    feeAtomic: '1',
    refundedAtomic: '0',
    recorded: false,
  };
  const server = await startFreeBuyerHttp(
    async () => ({ ...RESULT, payment }),
    { selection: SELECTION, maxTokens: 10 },
    {
      port: 0,
      token: OPERATOR_TOKEN,
      stream: async (_input, _signal, onDelta) => {
        await onDelta('ok');
        return { ...RESULT, payment };
      },
    },
  );
  try {
    const response = await operatorFetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'synthetic',
        messages: ASK,
        usage: { include: true },
      }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.usage, EXPECTED_USAGE);
    assert.deepEqual(body[PAID_BUYER.paymentField], payment);

    const streamed = await operatorFetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'synthetic',
        messages: ASK,
        stream: true,
        usage: { include: true },
      }),
    });
    assert.equal(streamed.status, 200);
    const final = (await readChunks(streamed)).at(-1);
    assert.deepEqual(final.usage, EXPECTED_USAGE);
    assert.deepEqual(final[PAID_BUYER.paymentField], payment);
  } finally {
    await server.close();
  }
});
