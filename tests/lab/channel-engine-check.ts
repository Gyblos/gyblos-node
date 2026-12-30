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
