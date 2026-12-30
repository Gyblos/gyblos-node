import assert from 'node:assert/strict';
import test from 'node:test';

import { chatApi, defaultChatApi } from '@gyblos/buyer/chat-api';
import { chatTurn } from '@gyblos/buyer/chat-cli-turn';
import { chatSession } from '@gyblos/node-app/buyer-chat-cli';

import { events, MODEL, TEXT } from './support/buyer-responses';

function completion(cachedInputTokens?: number) {
  return {
    ...TEXT,
    usage: {
      ...TEXT.usage,
      ...(cachedInputTokens !== undefined && { cachedInputTokens }),
    },
  };
}

function assertUsage(reply: unknown, expected: unknown) {
  assert.ok(reply && typeof reply === 'object' && 'usage' in reply);
  assert.deepEqual(reply.usage, expected);
}

void test('the three buyer APIs and their terminal events preserve each client’s cache usage shape', () => {
  const responses = chatApi('/v1/responses');
  const messages = chatApi('/v1/messages');
  assert.ok(responses);
  assert.ok(messages);
  for (const cached of [undefined, 0, 4, 7]) {
    const result = completion(cached);
    const details =
      cached === undefined ? undefined : { cached_tokens: cached };
    const input = { input_tokens: 7, output_tokens: 2, total_tokens: 9 };
    const responseUsage = {
      ...input,
      input_tokens_details: { cached_tokens: cached ?? 0 },
      output_tokens_details: { reasoning_tokens: 0 },
    };
    const messageUsage = {
      input_tokens: 7 - (cached ?? 0),
      output_tokens: 2,
      ...(cached !== undefined && { cache_read_input_tokens: cached }),
    };
    const chatUsage = {
      prompt_tokens: 7,
      completion_tokens: 2,
      total_tokens: 9,
      ...(details && { prompt_tokens_details: details }),
    };
    const terminal = (api: typeof defaultChatApi) =>
      api.stream(MODEL, false).close(result);
    assertUsage(events(terminal(responses)).at(-1).response, responseUsage);
    assertUsage(
      events(terminal(messages)).find(
        (frame) => frame.type === 'message_delta',
      ),
      messageUsage,
    );
    assertUsage(
      events(terminal(defaultChatApi).split('data: [DONE]')[0]!).at(-1),
      chatUsage,
    );
    assertUsage(responses.completion(MODEL, result), responseUsage);
    assertUsage(messages.completion(MODEL, result), messageUsage);
    assertUsage(defaultChatApi.completion(MODEL, result), chatUsage);
  }
});

async function session(json: boolean, cachedInputTokens?: number) {
  const prompts = ['hello', '/exit'];
  const printed: string[] = [];
  const documents: string[] = [];
  const format = defaultChatApi.stream(MODEL, false);
  const result = completion(cachedInputTokens);
  const body = format.delta(result.text, true) + format.close(result);
  await chatSession({
    model: MODEL,
    maxTokens: 8,
    maxAtomic: '0',
    json,
    request: async () =>
      new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
    read: async () => prompts.shift(),
    write: (text) => void printed.push(text),
    document: (text) => void documents.push(text),
  });
  return { printed: printed.join(''), documents: documents.join('') };
}

void test('buyer chat JSON retains the reported subset while total prompt tokens stay unchanged', async () => {
  for (const cachedInputTokens of [undefined, 0, 4, 7]) {
    const { documents } = await session(true, cachedInputTokens);
    const usage = JSON.parse(documents).data.usage;
    assert.deepEqual(usage, {
      input: 7,
      output: 2,
      ...(cachedInputTokens !== undefined && { cachedInputTokens }),
    });
  }
});

void test('buyer chat displays the reported subset separately and leaves legacy output unchanged', async () => {
  for (const cachedInputTokens of [undefined, 0, 4, 7]) {
    const { printed } = await session(false, cachedInputTokens);
    assert.match(printed, /^Tokens: 7 input, 2 output$/m);
    if (cachedInputTokens === undefined)
      assert.doesNotMatch(printed, /Cached input/);
    else
      assert.ok(
        printed.includes('Cached input: ' + cachedInputTokens + ' of 7 tokens'),
      );
  }
});

void test('the CLI ignores impossible optional counts without losing a channel approval', async () => {
  const approval = {
    approvedAtomic: '5',
    cumulativeAtomic: '5',
    depositAtomic: '12',
  };
  for (const value of [0, 2, -1, 3, 1.5, '1', null, {}, false]) {
    const last = {
      choices: [{ delta: {}, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: 2,
        completion_tokens: 3,
        prompt_tokens_details: { cached_tokens: value },
      },
      gyblos_payment: {
        verdict: 'approved',
        chargedAtomic: null,
        refundedAtomic: null,
        session: approval,
      },
    };
    const text = defaultChatApi.stream(MODEL, false).delta('done', true);
    const result = await chatTurn(
      {
        model: MODEL,
        maxTokens: 8,
        prompt: 'hello',
        paid: true,
        write: () => {},
      },
      async () =>
        new Response(
          text + 'data: ' + JSON.stringify(last) + '\n\ndata: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    assert.equal(result.status, 'complete');
    assert.deepEqual(result.payment?.session, approval);
    assert.deepEqual(result.usage, {
      input: 2,
      output: 3,
      ...((value === 0 || value === 2) && { cachedInputTokens: value }),
    });
  }
});
