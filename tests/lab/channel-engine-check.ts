import assert from 'node:assert/strict';
import { test } from 'node:test';

import { localEngine } from './channel-engines';

for (const mode of [true, false])
  void test(mode ? 'Ollama' : 'llama.cpp', async (t) => {
    const engine = await localEngine(t, mode);
    const result = await engine.generate({
      prompt: 'Count from one to three.',
      maxTokens: 32,
    });
    assert.ok(result.usage.outputTokens > 0);
    t.diagnostic('Output tokens ' + result.usage.outputTokens);
  });

void test('short Qwen answers expose visible text before a signed prefix is required', async (t) => {
  const engine = await localEngine(t, false, true);
  let visible = 0;
  const answer = await engine.generate({
    prompt:
      'Repeat these words exactly: red green blue orange yellow purple white black.',
    maxTokens: 16,
    signal: t.signal,
    onText: async (text) => {
      visible += text.length;
    },
  });
  assert.ok(visible > 0);
  assert.equal(visible, answer.text.length);
  assert.ok(answer.usage.outputTokens > 0 && answer.usage.outputTokens <= 16);
});
