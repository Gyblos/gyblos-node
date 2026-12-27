import assert from 'node:assert/strict';
import test from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import {
  ENGINE_DONE_REASONS,
  REASONING_LEVELS,
  type ReasoningLevel,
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
    let selected: ReasoningLevel | undefined;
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

void test('a stop sequence shows the text before it while the seller still generates', async (t) => {
  let shown: (() => void) | undefined;
  const before = new Promise<void>((resolve) => (shown = resolve));
  let early = '';
  const server = await startFreeBuyerHttp(
    async () => answer,
    { selection, maxTokens: 100 },
    {
      port: 0,
      token: OPERATOR_TOKEN,
      stream: async (_input, _signal, emit) => {
        await emit('Hello world STOP rest');
        await Promise.race([
          before,
          new Promise((resolve) => setTimeout(resolve, 500)),
        ]);
        early = received;
        return { ...answer, text: 'Hello world STOP rest', reasoning: '' };
      },
    },
  );
  t.after(server.close);
  let received = '';
  const response = await operatorFetch(server.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: selection.modelId,
      messages,
      stream: true,
      stop: 'STOP',
    }),
  });
  const decoder = new TextDecoder();
  for await (const part of response.body!) {
    received += decoder.decode(part, { stream: true });
    if (received.includes('Hello world ')) shown?.();
  }
  assert.match(early, /Hello world /);
  assert.doesNotMatch(received, /rest/);
});

void test('Messages thinking asked for with its text omitted is not sent', async (t) => {
  const server = await startFreeBuyerHttp(
    async () => answer,
    { selection, maxTokens: 100 },
    {
      port: 0,
      token: OPERATOR_TOKEN,
      stream: async (_input, _signal, emit) => {
        await emit('thought', undefined, true);
        await emit('answer');
        return answer;
      },
    },
  );
  t.after(server.close);
  for (const [display, visible] of [
    ['omitted', false],
    ['summarized', true],
  ] as const)
    for (const stream of [false, true]) {
      const response = await operatorFetch(
        new URL('/v1/messages', server.url),
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model: selection.modelId,
            messages,
            max_tokens: 100,
            stream,
            thinking: { type: 'adaptive', display },
          }),
        },
      );
      const body = await response.text();
      assert.equal(response.status, 200, body);
      assert.equal(body.includes('thought'), visible);
      assert.match(body, /answer/);
    }
});

void test('excluded reasoning stays private', async (t) => {
  const server = await startFreeBuyerHttp(
    async () => answer,
    { selection, maxTokens: 100 },
    {
      port: 0,
      token: OPERATOR_TOKEN,
      stream: async (_input, _signal, emit) => {
        await emit('thou', undefined, true);
        await emit('ght', undefined, true);
        await emit('answer');
        return answer;
      },
    },
  );
  t.after(server.close);
  const post = (fields: object) =>
    operatorFetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: selection.modelId, messages, ...fields }),
    });
  for (const stream of [false, true]) {
    const excluded = await post({
      stream,
      reasoning: { effort: 'high', exclude: true },
    });
    assert.equal(excluded.status, 200);
    const body = await excluded.text();
    assert.doesNotMatch(body, /thou|ght/);
    assert.match(body, /answer/);
    const stopped = await post({ stream, reasoning_effort: 'low', stop: 'sw' });
    assert.equal(stopped.status, 200);
    const visible = await stopped.text();
    assert.match(visible, /ght"/);
    assert.match(visible, /"content":"an"/);
    assert.doesNotMatch(visible, /swer/);
  }
});

for (const [stop, parts, text, thought] of [
  [
    'X',
    [
      ['ok', false],
      ['X', true],
      ['X', false],
    ],
    'ok',
    'X',
  ],
  [
    'X',
    [
      ['ok', true],
      ['X', false],
    ],
    '',
    'ok',
  ],
  [
    'END',
    [
      ['aE', false],
      ['b', true],
      ['N', false],
      ['c', true],
      ['Dhidden', false],
    ],
    'a',
    'bc',
  ],
  [
    'END',
    [
      ['planEND', true],
      ['ok', false],
      ['END', false],
    ],
    'ok',
    'planEND',
  ],
] as const) {
  void test(`a stop sequence cuts the answer and never the reasoning for ${JSON.stringify(parts)}`, async (t) => {
    const chunks = [...parts, ['hiddenXEND', false]] as const;
    const join = (thinking: boolean) =>
      chunks
        .filter(([, channel]) => channel === thinking)
        .map(([fragment]) => fragment)
        .join('');
    const server = await startFreeBuyerHttp(
      async () => answer,
      { selection, maxTokens: 100, tools: true },
      {
        port: 0,
        token: OPERATOR_TOKEN,
        stream: async (_input, _signal, emit) => {
          for (const [fragment, thinking] of chunks)
            await emit(fragment, undefined, thinking);
          return {
            ...answer,
            text: join(false),
            reasoning: join(true),
            toolCalls: [{ id: 'call', name: 'hidden', arguments: '{}' }],
          };
        },
      },
    );
    t.after(server.close);
    for (const anthropic of [false, true]) {
      const fields = anthropic
        ? {
            max_tokens: 100,
            thinking: { type: 'enabled', budget_tokens: 1024 },
            stop_sequences: [stop],
          }
        : { reasoning_effort: 'low', stop };
      const response = await operatorFetch(
        anthropic ? new URL('/v1/messages', server.url) : server.url,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model: selection.modelId,
            messages,
            stream: true,
            ...fields,
          }),
        },
      );
      const body = await response.text();
      assert.equal(response.status, 200, body);
      assert.doesNotMatch(
        body,
        /hidden|tool_calls|tool_use|INTERNAL|event: error/,
      );
      const frames = body
        .split('\n')
        .filter((line) => line.startsWith('data: {'))
        .map((line) => JSON.parse(line.slice(6)));
      const deltas = frames.map((frame) =>
        anthropic ? frame.delta : frame.choices[0].delta,
      );
      assert.equal(
        deltas.map((delta) => delta?.text ?? delta?.content).join(''),
        text,
      );
      assert.equal(
        deltas.map((delta) => delta?.thinking ?? delta?.reasoning).join(''),
        thought,
      );
      if (anthropic) {
        assert.equal(frames.at(-2).delta.stop_sequence, stop);
        assert.equal(frames.at(-2).usage.output_tokens, 3);
        assert.match(body, /event: message_stop/);
      } else {
        assert.equal(frames.at(-1).choices[0].finish_reason, 'stop');
        assert.equal(frames.at(-1).usage.completion_tokens, 3);
        assert.match(body, /data: \[DONE\]/);
      }
    }
  });
}
