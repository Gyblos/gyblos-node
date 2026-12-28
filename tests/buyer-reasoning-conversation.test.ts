import assert from 'node:assert/strict';
import test from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import type { FreeChatStreamExecutor } from '@gyblos/buyer/free-sse';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import {
  CONTROL_METERING_MODES,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';

import { batchConversation } from './support/batch-conversation';
import {
  DECLARED_MODEL,
  DECLARED_SELECTION,
  useDeclaredModel,
} from './support/batch-declared-seller';
import { OPERATOR_TOKEN, operatorFetch } from './support/buyer-http-auth';
import {
  chunk,
  DONE,
  FAKE_OPENAI_MODEL,
  finish,
  startFakeOpenAi,
  usage,
} from './support/fake-openai';

void test('three API turns reuse a synthetic channel and bill hosted reasoning as delivered output', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const live = f.offers.live;
  live.meter = DECLARED_METER;
  live.meteringMode = CONTROL_METERING_MODES.DECLARED;
  useDeclaredModel(f.offers);
  live.offer.reasoning = [REASONING_LEVELS.OFF, REASONING_LEVELS.HIGH];
  let turn = 0;
  const provider = await startFakeOpenAi((response) => {
    const thought =
      turn === 1 ? '' : chunk('', { reasoning_content: 'steps 🧠' });
    response
      .writeHead(200, { 'content-type': 'text/event-stream' })
      .end(
        thought + chunk('ok') + finish() + usage(3, turn === 1 ? 1 : 5) + DONE,
      );
  });
  t.after(provider.close);
  const engine = createOpenAiEngine(
    {
      base: provider.base,
      model: FAKE_OPENAI_MODEL,
      contextTokens: 32768,
      recountable: false,
      thinking: 'enable_thinking',
    },
    fetch,
  );
  f.offers.generate((input) => engine.generate(input));
  const stream: FreeChatStreamExecutor = async (input, signal, emit, model) => {
    const reasoning = model?.reasoning ?? REASONING_LEVELS.OFF;
    const quote = await f.quote(++turn, {
      reasoning,
      meteringMode: CONTROL_METERING_MODES.DECLARED,
      selection: DECLARED_SELECTION,
      model: DECLARED_MODEL,
    });
    const result = await f
      .buyer()
      .execute(quote, input, signal, (text, thinking) =>
        emit(text, undefined, thinking),
      );
    assert.equal(result.approval.approvedAtomic, turn === 1 ? '4' : '8');
    return result.value;
  };
  const server = await startFreeBuyerHttp(
    async () => {
      throw new Error('stream expected');
    },
    { selection: live.selection, maxTokens: 10 },
    { port: 0, token: OPERATOR_TOKEN, stream },
  );
  t.after(server.close);
  const messages = [{ role: 'user', content: 'hello' }];
  for (const [route, fields] of [
    ['chat/completions', { messages, max_tokens: 10 }],
    [
      'messages',
      {
        messages,
        max_tokens: 10,
        thinking: { type: 'enabled', budget_tokens: 3072 },
      },
    ],
    [
      'responses',
      { input: 'hello', max_output_tokens: 10, reasoning: { effort: 'high' } },
    ],
  ] as const) {
    const response = await operatorFetch(new URL('/v1/' + route, server.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: live.selection.modelId,
        ...fields,
        stream: true,
      }),
    });
    const body = await response.text();
    assert.equal(response.status, 200, body);
    assert.ok(body.includes('"ok"'), body);
    assert.equal(body.includes('steps 🧠'), route !== 'chat/completions', body);
    assert.doesNotMatch(body, /error":\{|response.failed/);
  }
  assert.equal(turn, 3);
  assert.equal(f.constructions(), 1);
  assert.deepEqual(f.rig.calls, ['deposit']);
});
