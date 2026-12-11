import assert from 'node:assert/strict';
import test from 'node:test';

import { OPENROUTER } from '@gyblos/buyer/constants';
import { parseFreeChat } from '@gyblos/buyer/free-chat';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';

const SELECTION = { modelId: 'synthetic', variant: null, quantization: null };
const ASK = [{ role: 'user', content: 'hi' }];
const USAGE = { inputTokens: 7, outputTokens: 9 };
const RESULT = {
  text: 'ok',
  usage: USAGE,
  finishReason: ENGINE_DONE_REASONS.STOP,
};

void test('the OpenRouter compatibility contract is exactly the owned accept-and-ignore list', () => {
  assert.equal(
    OPENROUTER.ignored.join(' '),
    'provider route transforms usage debug top_k min_p top_a repetition_penalty reasoning verbosity prediction',
  );
});

void test('an unowned router field is still refused', () => {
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

void test('the usage compatibility field never changes token usage or adds cost', async () => {
  const server = await startFreeBuyerHttp(
    async () => RESULT as never,
    { selection: SELECTION, maxTokens: 10 },
    { port: 0 },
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
  } finally {
    await server.close();
  }
});
