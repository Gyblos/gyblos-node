import assert from 'node:assert/strict';
import { test } from 'node:test';

import { prepareChosenMeter } from '@gyblos/buyer/session-meters';
import { questionBoundFor } from '@gyblos/buyer/session-requirements';
import { withBatchOutputLimit } from '@gyblos/protocol/batch-channel';
import { MODEL_IDS } from '@gyblos/protocol/constants';
import type { ChatTokenizer } from '@gyblos/protocol/engine';

const METER: ChatTokenizer = {
  count: (text) => text.length,
  input: (prompt) => prompt.length,
  chat: () => 42,
};
const INPUT = {
  messages: [{ role: 'user' as const, content: 'short question' }],
  maxTokens: 64,
};

void test('a pinned tokenizer still loading is waited for instead of replaced by the full maximum', async () => {
  const bound = questionBoundFor(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return METER;
  })(INPUT, MODEL_IDS.QWEN3_0_6B);
  assert.equal(bound.maxTokens, 64);
  assert.equal(await bound.inputTokens(), 42);
});

void test('a pinned tokenizer that fails to load refuses the bound rather than guessing', async () => {
  const bound = questionBoundFor(async () => {
    throw new Error('tokenizer unavailable');
  })(INPUT, MODEL_IDS.QWEN3_0_6B);
  await assert.rejects(bound.inputTokens());
});

void test('the bound prices no more output than the paid path serves', () => {
  const bound = questionBoundFor(async () => METER)(
    { ...INPUT, maxTokens: 65536 },
    MODEL_IDS.LLAMA_3_3_70B,
  );
  assert.equal(
    bound.maxTokens,
    withBatchOutputLimit({ maxTokens: 65536 }).maxTokens,
  );
  assert.equal(bound.maxTokens, 32768);
});

void test('a recountable model loads its own metering profile', async () => {
  const loaded: Array<string | undefined> = [];
  const bound = questionBoundFor(async (modelId?: string) => {
    loaded.push(modelId);
    return METER;
  })(INPUT, MODEL_IDS.QWEN3_6_35B_A3B);
  assert.equal(await bound.inputTokens(), 42);
  assert.deepEqual(loaded, [MODEL_IDS.QWEN3_6_35B_A3B]);
});

void test('a seller choice for an unpinned model does not load a tokenizer', async () => {
  let loads = 0;
  const meter = await prepareChosenMeter(
    async () => {
      loads += 1;
      return METER;
    },
    new AbortController().signal,
    MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214,
  );
  assert.equal(meter, undefined);
  assert.equal(loads, 0);
});
