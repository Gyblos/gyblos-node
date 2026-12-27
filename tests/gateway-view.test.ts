import assert from 'node:assert/strict';
import test from 'node:test';

import {
  calendar,
  chatControls,
  example,
  firstRequest,
  measures,
  readChat,
} from '@gyblos/gateway/view';

void test('daily metrics use UTC days, retain unknown token counts and include failed attempts', () => {
  const now = Date.UTC(2026, 11, 15, 23);
  const day = Date.UTC(2026, 11, 15);
  const days = calendar(
    now,
    [
      {
        day,
        total: 2,
        success: 1,
        input: null,
        output: null,
        metered: 0,
        latency: 200,
        ttft: null,
      },
    ],
    7,
  );
  assert.equal(days.length, 7);
  assert.equal(days.at(0)?.day, Date.UTC(2026, 11, 9));
  assert.equal(days.at(-1)?.total, 2);
  const overall = measures(days);
  assert.equal(overall.total, 2);
  assert.equal(overall.success, 1);
  assert.equal(overall.tokens, null);
});
void test('a catalog refresh never hides an unsent draft or failed message and cannot authorize a send', () => {
  const initial = {
    available: false,
    draft: '',
    error: '',
    busy: false,
    messageCount: 0,
  };
  assert.equal(chatControls(initial).showComposer, false);
  for (const pending of [
    { draft: 'draft' },
    { error: 'failed' },
    { messageCount: 1 },
    { busy: true },
  ]) {
    const control = chatControls({ ...initial, ...pending });
    assert.equal(control.showComposer, true);
    assert.equal(control.canSend, false);
  }
  const ready = chatControls({ ...initial, available: true });
  assert.equal(ready.canSend, true);
  assert.equal(ready.canReset, false);
  assert.equal(
    chatControls({ ...initial, available: true, busy: true }).canSend,
    false,
  );
});

void test('the copyable example uses an environment variable and a validated model', () => {
  const body = example('https://api.example.com', 'qwen3-0.6b');
  assert.ok(body.includes('$GYBLOS_API_KEY'));
  assert.ok(body.includes('qwen3-0.6b'));
  assert.throws(() => example('https://api.example.com', 'model; untrusted'));
});
void test('the first request on Overview never chooses a billed or credit-backed model implicitly', () => {
  const origin = 'https://api.example.com';
  const saved = [
    { id: 'kimi-k3', owned_by: 'gyblos', funding: 'welcome' },
    { id: 'openai/example', owned_by: 'openai', funding: 'byok' },
  ] as const;
  assert.match(firstRequest(origin, [...saved]), /\/v1\/models /);
  assert.match(
    firstRequest(origin, [
      ...saved,
      { id: 'qwen3-0.6b', owned_by: 'gyblos', funding: 'free' },
    ]),
    /qwen3-0.6b/,
  );
});
void test('chat handles an SSE fragment boundary and retains real usage only on completed streams', async () => {
  const answer: string[] = [];
  const response = new Response(
    'data: {"choices":[{"delta":{"content":"Hé"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":18,"completion_tokens":2}}\n\ndata: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  );
  const result = await readChat(response, (text) => answer.push(text));
  assert.equal(answer.join(''), 'Hé');
  assert.equal(result?.input, 18);
  await assert.rejects(
    readChat(
      new Response('data: {}\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      }),
      () => {},
    ),
  );
});

void test('Playground exports a minimal example for the selected model with no credentials or conversation', () => {
  const origin = 'https://api.example.org';
  const model = 'openrouter/vendor/selected';
  for (const language of ['cURL', 'Python', 'TypeScript'] as const) {
    const code = example(origin, model, language);
    assert.ok(code.includes(origin + '/v1'));
    assert.ok(code.includes(JSON.stringify(model)));
    assert.ok(code.includes('GYBLOS_API_KEY'));
    assert.ok(!code.includes('gyb_'));
    if (language === 'Python')
      assert.ok(
        code.includes('from openai import OpenAI') &&
          code.includes('base_url='),
      );
    if (language === 'TypeScript')
      assert.ok(code.includes('import OpenAI') && code.includes('baseURL:'));
    assert.throws(() => example('https://example.org;other', model, language));
  }
});
