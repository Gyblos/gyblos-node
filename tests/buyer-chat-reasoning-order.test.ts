import assert from 'node:assert/strict';
import test from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';

import { OPERATOR_TOKEN, operatorFetch } from './support/buyer-http-auth';
import { SYNTHETIC_IDENTITY } from './support/personal-identity';

type Fragment = readonly [text: string, thinking: boolean];
const selection = { modelId: 'synthetic', variant: null, quantization: null };

async function ask(
  t: { after(close: () => Promise<void>): void },
  path: string,
  fragments: readonly Fragment[],
  fields: object,
) {
  const join = (thinking: boolean) =>
    fragments
      .filter(([, channel]) => channel === thinking)
      .map(([text]) => text)
      .join('');
  const answer = {
    text: join(false),
    reasoning: join(true),
    finishReason: ENGINE_DONE_REASONS.STOP,
    usage: { inputTokens: 2, outputTokens: 3 },
  };
  const server = await startFreeBuyerHttp(
    async () => answer,
    { selection, maxTokens: 100 },
    {
      port: 0,
      token: OPERATOR_TOKEN,
      identity: SYNTHETIC_IDENTITY,
      stream: async (_input, _signal, emit) => {
        for (const [text, thinking] of fragments)
          await emit(text, undefined, thinking);
        return answer;
      },
    },
  );
  t.after(server.close);
  const response = await operatorFetch(new URL(`/v1/${path}`, server.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: selection.modelId,
      messages: [{ role: 'user', content: 'hello' }],
      max_tokens: 100,
      ...fields,
    }),
  });
  const body = await response.text();
  assert.equal(response.status, 200, body);
  return body;
}
const frames = (body: string) =>
  body
    .split('\n')
    .filter((line) => line.startsWith('data: {'))
    .map((line) => JSON.parse(line.slice(6)));

for (const [name, fragments, thought] of [
  [
    'reasoning after the stop sequence',
    [
      ['think ', true],
      ['okSTOP', false],
      ['more', true],
      [' tail', false],
    ],
    'think more',
  ],
  [
    'reasoning whose end the mask holds back',
    [
      ['look in /home/user', true],
      ['ok', false],
      ['STOP tail', false],
    ],
    `look in ${SYNTHETIC_IDENTITY.home}`,
  ],
] as const)
  void test(`a stopped stream ends normally with ${name}`, async (t) => {
    const body = await ask(t, 'chat/completions', fragments, {
      stream: true,
      reasoning_effort: 'low',
      stop: 'STOP',
    });
    assert.doesNotMatch(body, /INTERNAL|tail/);
    assert.match(body, /data: \[DONE\]/);
    const deltas = frames(body).map((frame) => frame.choices[0].delta);
    assert.equal(deltas.map((delta) => delta.content).join(''), 'ok');
    assert.equal(deltas.map((delta) => delta.reasoning).join(''), thought);
  });

void test('reasoning the mask holds back is shown before the answer starts', async (t) => {
  const body = await ask(
    t,
    'messages',
    [
      ['look in /home/user', true],
      ['answer', false],
    ],
    { stream: true, thinking: { type: 'adaptive' } },
  );
  const blocks = frames(body)
    .filter((frame) => frame.type === 'content_block_start')
    .map((frame) => frame.content_block.type);
  assert.deepEqual(blocks, ['thinking', 'text']);
});

void test('a placeholder split around the answer does not fail the stream', async (t) => {
  const body = await ask(
    t,
    'chat/completions',
    [
      ['look in /home/us', true],
      ['answer', false],
      ['er now', true],
    ],
    { stream: true, reasoning_effort: 'low' },
  );
  assert.doesNotMatch(body, /INTERNAL/);
  assert.match(body, /data: \[DONE\]/);
});

void test('Messages thinking blocks carry the signature field clients require', async (t) => {
  for (const stream of [false, true]) {
    const body = await ask(
      t,
      'messages',
      [
        ['thought', true],
        ['answer', false],
      ],
      { stream, output_config: { effort: 'high' } },
    );
    const block = stream
      ? frames(body).find((frame) => frame.type === 'content_block_start')
          .content_block
      : JSON.parse(body).content[0];
    assert.equal(block.type, 'thinking');
    assert.equal(block.signature, '');
  }
});
