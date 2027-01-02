// Common tools and measured outcomes are independent of price; synthetic ports only, no financial operations.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  generateInference,
  prepareInference,
  verifyInferenceUsage,
} from '@gyblos/inference/conversation';
import { recountedMeter } from '@gyblos/node/free-meter';
import { readingSpeedEngine } from '@gyblos/node/reading-speed';
import {
  CACHE_USAGE_OPTION,
  ENGINE_ERROR_CODES,
  FREE_EXECUTION_CODES,
} from '@gyblos/protocol/constants';
import type {
  ChatTokenizer,
  Engine,
  EngineInput,
} from '@gyblos/protocol/engine';
import { matchFreeExecutionResponse } from '@gyblos/protocol/free-execution';
import {
  INFERENCE_CODES,
  type InferenceBuildInput,
  type InferenceResult,
} from '@gyblos/protocol/inference';
import { signOfferV2 } from '@gyblos/protocol/offer-v2';
import { TOOL_CALLS_DONE, TOOL_CHOICES } from '@gyblos/protocol/tools';

import { freeSellerFixture, freeSellerSignal } from './support/free-seller';

const CALL = { id: 'call_test', name: 'get_time', arguments: '{"zone":"UTC"}' };
const INPUT: InferenceBuildInput = {
  messages: [{ role: 'user', content: 'synthetic' }],
  maxTokens: 64,
  tools: [{ name: 'get_time', parameters: '{"type":"object"}' }],
  toolChoice: TOOL_CHOICES.AUTO,
};
const RESULT: InferenceResult = {
  text: '',
  toolCalls: [CALL],
  finishReason: TOOL_CALLS_DONE,
  usage: { inputTokens: 20, outputTokens: 7 },
};
const tokenizer = (): ChatTokenizer => ({
  input: () => 1,
  count: () => 1,
  chat(messages, tools) {
    assert.deepEqual(messages, INPUT.messages);
    assert.deepEqual(tools, INPUT.tools);
    return 20;
  },
  output(text, calls) {
    assert.equal(text, '');
    assert.deepEqual(calls, [CALL]);
    return 7;
  },
});
function engine(seen: EngineInput[]): Engine {
  return {
    supportsTools: () => true,
    describe: async () => ({ name: 'synthetic', contextTokens: 256 }),
    capabilities: () => ({
      reportsUsage: true,
      logprobs: false,
      cancellable: true,
      recountable: true,
      modelIdentity: 'name-only',
    }),
    generate: async (input) => {
      seen.push(input);
      return {
        ...RESULT,
        usage: {
          ...RESULT.usage,
          totalDurationNs: 0,
          loadDurationNs: 0,
          inputDurationNs: 0,
          outputDurationNs: 0,
        },
      };
    },
  };
}
void test('common preparation measures definitions and refuses unsupported tools before generation', () => {
  const seen: EngineInput[] = [];
  const meter = recountedMeter(tokenizer());
  assert.equal(
    prepareInference(INPUT, {
      engine: engine(seen),
      meter,
      contextTokens: 256,
    }),
    20,
  );
  assert.throws(
    () =>
      prepareInference(INPUT, {
        engine: { supportsTools: () => false },
        meter,
        contextTokens: 256,
      }),
    { code: INFERENCE_CODES.UNSUPPORTED },
  );
  assert.equal(seen.length, 0);
});
void test('common generation preserves tools and measures a tool-only answer as positive output', async () => {
  const seen: EngineInput[] = [];
  const result = await generateInference({
    engine: engine(seen),
    input: INPUT,
    meter: recountedMeter(tokenizer()),
    contextTokens: 256,
    inputTokens: 20,
    signal: new AbortController().signal,
  });
  assert.deepEqual(result, RESULT);
  assert.deepEqual(seen[0]?.tools, INPUT.tools);
  assert.equal(seen[0]?.toolChoice, INPUT.toolChoice);
});
void test('common buyer verification recounts tools and refuses changed usage', () => {
  assert.deepEqual(
    verifyInferenceUsage(INPUT, RESULT, tokenizer()),
    RESULT.usage,
  );
  assert.throws(
    () =>
      verifyInferenceUsage(
        INPUT,
        { ...RESULT, usage: { inputTokens: 20, outputTokens: 0 } },
        tokenizer(),
      ),
    { code: INFERENCE_CODES.INVALID },
  );
  const { output: _output, ...missing } = tokenizer();
  assert.throws(() => verifyInferenceUsage(INPUT, RESULT, missing), {
    code: INFERENCE_CODES.UNSUPPORTED,
  });
});
void test('a request already cancelled never starts common generation', async () => {
  const seen: EngineInput[] = [];
  const controller = new AbortController();
  controller.abort(new Error('synthetic abort'));
  await assert.rejects(
    generateInference({
      engine: engine(seen),
      input: INPUT,
      meter: recountedMeter(tokenizer()),
      contextTokens: 256,
      inputTokens: 20,
      signal: controller.signal,
    }),
    controller.signal.reason,
  );
  assert.equal(seen.length, 0);
});

void test('a failing observation cannot change a generated answer or its metered usage', async () => {
  const seen: EngineInput[] = [];
  const result = await generateInference({
    engine: engine(seen),
    input: INPUT,
    meter: recountedMeter(tokenizer()),
    contextTokens: 256,
    inputTokens: 20,
    signal: new AbortController().signal,
    generated: () => {
      throw new Error('synthetic observer');
    },
  });
  assert.deepEqual(result, RESULT);
  assert.equal(seen.length, 1);
});

void test('an answer whose tool calls the tokenizer refuses is an invalid engine answer', async () => {
  const meter = recountedMeter({
    ...tokenizer(),
    output: () => {
      throw new Error('synthetic refusal');
    },
  });
  await assert.rejects(
    generateInference({
      engine: engine([]),
      input: INPUT,
      meter,
      contextTokens: 256,
      inputTokens: 20,
      signal: new AbortController().signal,
    }),
    { code: ENGINE_ERROR_CODES.INVALID_RESPONSE },
  );
});

void test('negotiated generation holds an observed subset of the engine count to the billed input', async () => {
  const original = engine([]);
  async function answer(
    cached: number | undefined,
    cacheUsage = true,
    raw = 22,
  ) {
    return generateInference({
      engine: readingSpeedEngine({
        ...original,
        async generate(input) {
          if (cached !== undefined) input.onCachedInput?.(cached);
          const result = await original.generate(input);
          return { ...result, usage: { ...result.usage, inputTokens: raw } };
        },
      }).engine,
      cacheUsage,
      input: INPUT,
      meter: recountedMeter(tokenizer()),
      contextTokens: 256,
      inputTokens: 20,
      signal: new AbortController().signal,
    });
  }
  for (const cachedInputTokens of [0, 9, 20])
    assert.deepEqual((await answer(cachedInputTokens)).usage, {
      ...RESULT.usage,
      cachedInputTokens,
    });
  for (const cached of [undefined, -1, 2.5, 21, Number.NaN])
    assert.deepEqual((await answer(cached)).usage, {
      ...RESULT.usage,
      ...(cached === 21 && { cachedInputTokens: 20 }),
    });
  assert.deepEqual((await answer(15, true, 14)).usage, RESULT.usage);
  assert.deepEqual((await answer(9, false)).usage, RESULT.usage);
});

void test('a free response reports measured reads only when the signed option was selected', async () => {
  const seller = await freeSellerFixture();
  const peer = seller.source.request.params.buyerNodeId;
  const observed: (number | undefined)[] = [];
  seller.options.upstream = {
    cacheKey: (buyer) =>
      buyer === peer ? 'synthetic-cache-key' : 'unexpected',
    record: (usage) => observed.push(usage?.cachedInputTokens),
  };
  const { generate } = seller.options.engine;
  seller.options.engine.generate = async (input) => {
    const answer = await generate(input);
    return {
      ...answer,
      usage: {
        ...answer.usage,
        cachedInputTokens: 0,
        cacheWriteInputTokens: 2,
      },
    };
  };
  const first = await seller.request();
  const initial = await seller.service.respond(first, peer, freeSellerSignal());
  const legacy = await matchFreeExecutionResponse(initial, first);
  assert.equal(seller.lastInput()?.promptCacheKey, 'synthetic-cache-key');
  assert.equal(Object.hasOwn(legacy.usage, 'cacheWriteInputTokens'), false);
  assert.equal(Object.hasOwn(legacy.usage, 'cachedInputTokens'), false);
  const result = {
    ...legacy,
    usage: { ...legacy.usage, cachedInputTokens: 0 },
  };
  await assert.rejects(
    matchFreeExecutionResponse({ ...initial, result }, first),
    {
      code: FREE_EXECUTION_CODES.BINDING,
    },
  );
  const second = await seller.request(2);
  second.quote = await signOfferV2(
    { ...second.quote.offer, options: [CACHE_USAGE_OPTION] },
    seller.source.ownerSigner,
  );
  const reply = await seller.service.respond(second, peer, freeSellerSignal());
  assert.deepEqual(await matchFreeExecutionResponse(reply, second), result);
  assert.equal(seller.lastInput()?.promptCacheKey, 'synthetic-cache-key');
  assert.deepEqual(observed, [0, 0]);
});

void test('buyer recount validates cache reads independently of tool output', () => {
  const usage = { ...RESULT.usage, cachedInputTokens: 7 };
  assert.deepEqual(
    verifyInferenceUsage(INPUT, { ...RESULT, usage }, tokenizer()),
    usage,
  );
  for (const cachedInputTokens of [-1, 1.25, 21]) {
    const invalid = { ...RESULT, usage: { ...usage, cachedInputTokens } };
    assert.throws(() => verifyInferenceUsage(INPUT, invalid, tokenizer()), {
      code: INFERENCE_CODES.INVALID,
    });
  }
});
