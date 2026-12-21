import assert from 'node:assert/strict';
import { test } from 'node:test';

import { generateInference } from '@gyblos/inference/conversation';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import {
  ENGINE_DONE_REASONS,
  ENGINE_ERROR_CODES,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import type {
  Engine,
  EngineInput,
  EngineResult,
} from '@gyblos/protocol/engine';
import type { InferenceBuildInput } from '@gyblos/protocol/inference';

const usage = {
  inputTokens: 3,
  outputTokens: 4,
  totalDurationNs: 0,
  loadDurationNs: 0,
  inputDurationNs: 0,
  outputDurationNs: 0,
};

function engine(seen: EngineInput[], result: EngineResult): Engine {
  return {
    supportsTools: () => false,
    describe: async () => ({ name: 'synthetic', contextTokens: 256 }),
    capabilities: () => ({
      reportsUsage: true,
      logprobs: false,
      cancellable: true,
      recountable: false,
      modelIdentity: 'name-only',
    }),
    generate: async (input) => {
      seen.push(input);
      return result;
    },
  };
}

const build: InferenceBuildInput = {
  messages: [{ role: 'user', content: 'synthetic' }],
  maxTokens: 64,
};

void test('generateInference passes the requested level to the engine and returns the reasoning it delivered', async () => {
  const seen: EngineInput[] = [];
  const result = await generateInference({
    engine: engine(seen, {
      text: 'ok',
      reasoning: 'think',
      usage,
      finishReason: ENGINE_DONE_REASONS.STOP,
    }),
    input: build,
    reasoning: REASONING_LEVELS.HIGH,
    meter: DECLARED_METER,
    contextTokens: 256,
    inputTokens: 3,
    signal: new AbortController().signal,
  });
  assert.equal(seen[0]?.reasoning, REASONING_LEVELS.HIGH);
  assert.equal(result.text, 'ok');
  assert.equal(result.reasoning, 'think');
});

void test('an off request whose engine returns reasoning is an invalid response', async () => {
  await assert.rejects(
    generateInference({
      engine: engine([], {
        text: 'ok',
        reasoning: 'think',
        usage,
        finishReason: ENGINE_DONE_REASONS.STOP,
      }),
      input: build,
      reasoning: REASONING_LEVELS.OFF,
      meter: DECLARED_METER,
      contextTokens: 256,
      inputTokens: 3,
      signal: new AbortController().signal,
    }),
    { code: ENGINE_ERROR_CODES.INVALID_RESPONSE },
  );
});
