import assert from 'node:assert/strict';
import test from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import {
  ENGINE_DONE_REASONS,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';

import { OPERATOR_TOKEN, operatorFetch } from './support/buyer-http-auth';

const selection = { modelId: 'synthetic', variant: null, quantization: null };
const messages = [{ role: 'user', content: 'hello' }];
const answer = {
  text: 'answer',
  reasoning: 'thought',
  finishReason: ENGINE_DONE_REASONS.STOP,
  usage: { inputTokens: 2, outputTokens: 3, reasoningTokens: 2 },
};
for (const [path, fields, level, whole, delta] of [
  [
    'chat/completions',
    { messages, reasoning_effort: 'low' },
    REASONING_LEVELS.LOW,
    '"reasoning":"thought"',
    '"reasoning":"thought"',
  ],
  [
    'chat/completions',
    { messages, reasoning: { effort: 'medium' } },
    REASONING_LEVELS.MEDIUM,
    '"reasoning":"thought"',
    '"reasoning":"thought"',
  ],
  [
    'messages',
    {
      messages,
      max_tokens: 4096,
      thinking: { type: 'enabled', budget_tokens: 3072 },
    },
    REASONING_LEVELS.HIGH,
    '"thinking":"thought"',
    'thinking_delta',
  ],
  [
    'responses',
    { input: 'hello', reasoning: { effort: 'high' } },
    REASONING_LEVELS.HIGH,
    '"type":"reasoning"',
    'response.reasoning_summary_text.delta',
  ],
] as const) {
  void test(`${path} routes ${level} and separates reasoning from the answer`, async (t) => {
    let selected;
    const server = await startFreeBuyerHttp(
      async (_input, _signal, _emit, model) => {
        selected = model?.reasoning;
        return answer;
      },
      { selection, maxTokens: 4096 },
      {
        port: 0,
        token: OPERATOR_TOKEN,
        stream: async (_input, _signal, emit, model) => {
          selected = model?.reasoning;
          await emit('thought', undefined, true);
          await emit('answer');
          return answer;
        },
      },
    );
    t.after(server.close);
    for (const stream of [false, true]) {
      selected = undefined;
      const res = await operatorFetch(new URL('/v1/' + path, server.url), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: selection.modelId, ...fields, stream }),
      });
      const body = await res.text();
      assert.equal(res.status, 200, body);
      assert.equal(selected, level);
      assert.ok(body.includes(stream ? delta : whole), body);
      assert.ok(body.includes('answer') && body.includes('thought'));
    }
  });
}
