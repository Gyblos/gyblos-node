// A tool call the engine cut at its output limit, through the real paid session with a synthetic engine: the
// buyer approves the input and the text it received, never the arguments it did not. Then the three client
// formats: the answer ends as cut by length, with no call and no error.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { chargeV2 } from '@gyblos/core/pricing-v2';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';

import { blockProduct } from './support/batch-block-product';
import {
  DECLARED,
  declaredSeller,
  input,
  PRICES,
} from './support/batch-declared-seller';
import { OPERATOR_TOKEN, operatorFetch } from './support/buyer-http-auth';

const SELECTION = { modelId: 'synthetic', variant: null, quantization: null };

async function paidCut(t: TestContext, text: string, outputTokens: number) {
  const f = await blockProduct({
    offer: declaredSeller(
      outputTokens,
      text,
      undefined,
      ENGINE_DONE_REASONS.LENGTH,
    ),
    declared: true,
  });
  t.after(f.close);
  const result = await f.buyer.execute(
    await f.offers.quote(1, DECLARED),
    input(f.offers),
  );
  return { result, paid: f.f.buyer.snapshot().cumulativeAtomic };
}

void test('a cut call with no text is paid for its input and one token', async (t) => {
  const { result, paid } = await paidCut(t, '', 1);
  assert.equal(result.text, '');
  assert.equal(result.finishReason, ENGINE_DONE_REASONS.LENGTH);
  assert.equal(paid, String(chargeV2({ input: 7, output: 1 }, PRICES)));
});

void test('a cut call after some text is paid for its input and that text', async (t) => {
  const { result, paid } = await paidCut(t, 'I will write it', 4);
  assert.equal(result.text, 'I will write it');
  assert.equal(result.finishReason, ENGINE_DONE_REASONS.LENGTH);
  assert.equal(paid, String(chargeV2({ input: 7, output: 4 }, PRICES)));
});

for (const text of ['', 'I will write it'])
  void test(`the three formats end a cut call as cut by length (${text ? 'text' : 'no text'})`, async (t) => {
    const answer = async () => ({
      text,
      usage: { inputTokens: 7, outputTokens: 1 },
      finishReason: ENGINE_DONE_REASONS.LENGTH,
    });
    const http = await startFreeBuyerHttp(
      answer,
      { selection: SELECTION, maxTokens: 100 },
      {
        port: 0,
        token: OPERATOR_TOKEN,
        stream: async (_input, _signal, onDelta) => {
          if (text) await onDelta(text);
          return answer();
        },
      },
    );
    t.after(() => http.close());
    const ask = async (path: string, body: object) => {
      const response = await operatorFetch(new URL(path, http.url), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'synthetic', ...body }),
      });
      const text = await response.text();
      assert.equal(response.status, 200, text);
      return text;
    };
    const messages = [{ role: 'user', content: 'Write the file' }];
    for (const stream of [false, true]) {
      const openAi = await ask('/v1/chat/completions', { messages, stream });
      assert.match(openAi, /"finish_reason":"length"/);
      const anthropic = await ask('/v1/messages', {
        messages,
        stream,
        max_tokens: 100,
      });
      assert.match(anthropic, /"stop_reason":"max_tokens"/);
      const responses = await ask('/v1/responses', {
        input: 'Write the file',
        stream,
      });
      assert.match(responses, /"reason":"max_output_tokens"/);
      for (const body of [openAi, anthropic, responses])
        assert.doesNotMatch(
          body,
          /tool_calls":\[|tool_use|function_call|error":\{/,
        );
    }
  });
