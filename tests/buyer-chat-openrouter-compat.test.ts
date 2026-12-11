import assert from 'node:assert/strict';
import test from 'node:test';

import { OPENROUTER, PAID_BUYER } from '@gyblos/buyer/constants';
import { parseFreeChat } from '@gyblos/buyer/free-chat';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import type { ChatResult } from '@gyblos/buyer/free-sse';
import { SESSION_VERDICTS } from '@gyblos/node/constants';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';

const SELECTION = { modelId: 'synthetic', variant: null, quantization: null };
const ASK = [{ role: 'user', content: 'hi' }];
const USAGE = { inputTokens: 7, outputTokens: 9 };
const RESULT: ChatResult = {
  text: 'ok',
  usage: USAGE,
  finishReason: ENGINE_DONE_REASONS.STOP,
};

void test('the OpenRouter compatibility contract is exactly the owned accept-and-ignore list', () => {
  assert.deepEqual(
    [...OPENROUTER.ignored].sort(),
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
      'reasoning',
      'verbosity',
      'prediction',
    ].sort(),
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

void test('provider and usage stay scoped to Chat Completions', async () => {
  const server = await startFreeBuyerHttp(
    async () => RESULT,
    { selection: SELECTION, maxTokens: 10 },
    { port: 0 },
  );
  try {
    const root = server.url.replace(/\/v1\/chat\/completions$/, '');
    const post = (path: string, body: unknown) =>
      fetch(`${root}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    for (const extra of [
      { provider: { sort: 'price' } },
      { usage: { include: true } },
    ]) {
      assert.equal(
        (
          await post('/v1/messages', {
            model: 'synthetic',
            max_tokens: 5,
            messages: ASK,
            ...extra,
          })
        ).status,
        400,
      );
      assert.equal(
        (
          await post('/v1/responses', {
            model: 'synthetic',
            input: 'hi',
            ...extra,
          })
        ).status,
        400,
      );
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
      stream: async (_input, _signal, onDelta) => {
        await onDelta('ok');
        return RESULT;
      },
    },
  );
  try {
    const readUsage = async (usage?: unknown) => {
      const response = await fetch(server.url, {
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
    const expected = {
      prompt_tokens: USAGE.inputTokens,
      completion_tokens: USAGE.outputTokens,
      total_tokens: USAGE.inputTokens + USAGE.outputTokens,
    };
    assert.deepEqual(await readUsage(), expected);
    assert.deepEqual(await readUsage({ include: false }), expected);
    assert.deepEqual(await readUsage({ include: true }), expected);

    const readStreamUsage = async (usage?: unknown) => {
      const response = await fetch(server.url, {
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
      const chunks = (await response.text())
        .split('\n\n')
        .filter((block) => block.includes('data: {'))
        .map((block) => JSON.parse(block.slice(block.indexOf('data: ') + 6)));
      return chunks.at(-1).usage;
    };
    assert.deepEqual(await readStreamUsage(), expected);
    assert.deepEqual(await readStreamUsage({ include: false }), expected);
    assert.deepEqual(await readStreamUsage({ include: true }), expected);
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
    { port: 0 },
  );
  try {
    const response = await fetch(server.url, {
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
    assert.deepEqual(body.usage, {
      prompt_tokens: USAGE.inputTokens,
      completion_tokens: USAGE.outputTokens,
      total_tokens: USAGE.inputTokens + USAGE.outputTokens,
    });
    assert.deepEqual(body[PAID_BUYER.paymentField], payment);
  } finally {
    await server.close();
  }
});
