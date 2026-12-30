import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { chargeUsageV2 } from '@gyblos/core/pricing-v2';
import { createAnthropicEngine } from '@gyblos/engine-anthropic/engine';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import { DECLARED_METER, recountedMeter } from '@gyblos/node/free-meter';
import {
  CACHE_USAGE_OPTION,
  CONTROL_METERING_MODES,
  FREE_CREDIT,
  REQUEST_OPTIONS,
} from '@gyblos/protocol/constants';
import type { InferenceOfferV2 } from '@gyblos/protocol/control-types';
import type { Engine } from '@gyblos/protocol/engine';
import type { ToolCall } from '@gyblos/protocol/tools';

import { blockProduct, blockTestMeter } from './support/batch-block-product';
import { DECLARED, useDeclaredModel } from './support/batch-declared-seller';
import { BUDGET, remaining } from './support/free-credits-usage-helpers';
import {
  chunk,
  FIRST_CALL,
  INTRO,
  LIMA,
  ONE,
  openAiArguments,
  openAiCall,
  openAiEnd,
  sse,
  streamed,
  TOOLS,
  UTC,
} from './support/two-call-stream';
import { welcomeFixture } from './support/welcome-spending';

const { PARALLEL_TOOL_CALLS } = REQUEST_OPTIONS;
const INPUT = 40;
const RATES = {
  inputAtomicPerMtok: '1000000000',
  outputAtomicPerMtok: '1000000',
};
const PRICES = { ...RATES, cachedInputAtomicPerMtok: '100000000' };
const letters = (text: string, calls: readonly ToolCall[] = []) =>
  calls.reduce(
    (sum, call) => sum + call.name.length + call.arguments.length,
    text.length,
  );
const METER = {
  ...blockTestMeter,
  input: () => INPUT,
  chat: () => INPUT,
  output: (text: string, calls?: readonly ToolCall[]) => letters(text, calls),
};

function openAi(reads?: number, spoken = true) {
  const usage = {
    prompt_tokens: INPUT,
    completion_tokens: 6,
    ...(reads !== undefined && {
      prompt_tokens_details: { cached_tokens: reads },
    }),
  };
  const intro = {
    choices: [{ index: 0, delta: { content: INTRO }, finish_reason: null }],
    ...(spoken && { usage }),
  };
  const { respond } = streamed([
    sse(intro),
    openAiCall(0, 'a', UTC),
    openAiCall(1, 'b'),
    openAiArguments(1, LIMA),
    ...openAiEnd(),
  ]);
  return createOpenAiEngine(
    {
      base: 'http://127.0.0.1:9/v1',
      model: 'm',
      contextTokens: 8192,
      recountable: false,
    },
    async () => respond(),
  );
}

function openAiAtOnce(reads: number) {
  const { respond } = streamed([
    chunk({ content: INTRO }),
    sse({
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: ['a', 'b'].map((id, index) => ({
              index,
              id,
              function: { name: FIRST_CALL.name, arguments: UTC },
            })),
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: {
        prompt_tokens: INPUT,
        completion_tokens: 30,
        prompt_cache_hit_tokens: reads,
      },
    }),
  ]);
  return createOpenAiEngine(
    {
      base: 'http://127.0.0.1:9/v1',
      model: 'm',
      contextTokens: 8192,
      recountable: false,
    },
    async () => respond(),
  );
}

function anthropic(usage: Record<string, number>) {
  const call = (index: number, id: string) =>
    sse({
      type: 'content_block_start',
      index,
      content_block: { type: 'tool_use', id, name: FIRST_CALL.name, input: {} },
    });
  const { respond } = streamed([
    sse({ type: 'message_start', message: { usage } }),
    sse({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: INTRO },
    }),
    call(1, 'a'),
    sse({
      type: 'content_block_delta',
      index: 1,
      delta: { type: 'input_json_delta', partial_json: UTC },
    }),
    call(2, 'b'),
  ]);
  return createAnthropicEngine(
    {
      base: 'https://api.example',
      model: 'm',
      contextTokens: 8192,
      apiKey: 'synthetic',
    },
    async () => respond(),
  );
}

type Mode = 'block' | 'recounted whole' | 'declared whole';

async function cutAtSecondCall(
  t: TestContext,
  mode: Mode,
  engine: Engine,
  patch: Partial<InferenceOfferV2> = {},
) {
  const declared = mode === 'declared whole';
  const f = await blockProduct({
    ...(mode === 'block'
      ? { perConnection: true, blockTargetTokens: 64 }
      : { blocks: false }),
    ...(declared ? { declared } : { meter: METER }),
    depositAtomic: '1000000',
    offer(offers) {
      if (declared) {
        offers.live.meter = DECLARED_METER;
        offers.live.meteringMode = CONTROL_METERING_MODES.DECLARED;
        useDeclaredModel(offers);
      } else offers.live.meter = recountedMeter(METER);
      Object.assign(offers.live.offer, { prices: PRICES });
    },
  });
  t.after(f.close);
  f.offers.live.engine.supportsTools = () => true;
  f.offers.generate(engine.generate);
  const terms = {
    ...(declared ? DECLARED : {}),
    maxTokens: 100,
    maxAtomic: '500000',
    prices: PRICES,
    options: [PARALLEL_TOOL_CALLS, CACHE_USAGE_OPTION],
    ...patch,
  };
  const { toolCalls, usage } = await f.buyer.execute(
    await f.offers.quote(1, terms),
    {
      messages: f.offers.input.messages,
      maxTokens: 100,
      tools: TOOLS,
      options: ONE,
    },
  );
  assert.deepEqual(toolCalls, [FIRST_CALL]);
  const charged = String(chargeUsageV2(usage, terms.prices));
  for (const side of [f.f.buyer, f.f.seller()]) {
    assert.equal(side.snapshot().cumulativeAtomic, charged);
    assert.equal(side.snapshot().reservedAtomic, '0');
  }
  return usage;
}

for (const mode of ['block', 'recounted whole', 'declared whole'] as const) {
  void test(`a ${mode} answer cut at its second call pays for the reads its engine had reported`, async (t) => {
    for (const reads of [38, 0]) {
      const usage = await cutAtSecondCall(t, mode, openAi(reads));
      assert.equal(usage.inputTokens, INPUT);
      assert.equal(usage.cachedInputTokens, reads);
    }
    const together = await cutAtSecondCall(t, mode, openAiAtOnce(8));
    assert.equal(together.cachedInputTokens, 8);
  });

  void test(`a ${mode} answer cut at its second call without a measurement pays the cached rate`, async (t) => {
    for (const spoken of [true, false]) {
      const engine = openAi(undefined, spoken);
      const usage = await cutAtSecondCall(t, mode, engine);
      assert.equal(usage.cachedInputTokens, usage.inputTokens);
    }
  });

  void test(`a ${mode} answer cut at its second call claims no reads the quote did not agree`, async (t) => {
    const unpriced = await cutAtSecondCall(t, mode, openAi(), {
      prices: RATES,
    });
    assert.equal(unpriced.cachedInputTokens, undefined);
    const ordinary = await cutAtSecondCall(t, mode, openAi(38), {
      prices: RATES,
      options: [PARALLEL_TOOL_CALLS],
    });
    assert.equal(ordinary.cachedInputTokens, undefined);
  });
}

void test('an Anthropic answer cut at its second call keeps its count, unless the count has no input', async (t) => {
  const mode = 'declared whole';
  const measured = { input_tokens: 2, cache_read_input_tokens: 38 };
  const kept = await cutAtSecondCall(t, mode, anthropic(measured));
  assert.deepEqual([kept.inputTokens, kept.cachedInputTokens], [INPUT, 38]);
  const empty = { input_tokens: 0, cache_read_input_tokens: 0 };
  const unknown = await cutAtSecondCall(t, mode, anthropic(empty));
  assert.equal(unknown.cachedInputTokens, unknown.inputTokens);
});

for (const stream of [true, false])
  void test(`signup credit for an answer cut at its second call uses the same count (streamed: ${stream})`, async (t) => {
    for (const [engine, reads] of [
      [openAi(8), 8],
      [openAi(), undefined],
      [anthropic({ input_tokens: 32, cache_read_input_tokens: 8 }), 8],
    ] as const) {
      const f = await welcomeFixture(
        false,
        false,
        false,
        [PARALLEL_TOOL_CALLS],
        { price: '0' },
      );
      t.after(() => f.credit.sqlite.raw.close());
      f.live.meter = DECLARED_METER;
      f.live.engine = engine;
      const posted = t.mock.method(f.credit, 'post');
      const asked = {
        ...f.request,
        input: { ...f.request.input, tools: TOOLS, options: ONE },
      };
      const { signal } = new AbortController();
      const { result, error } = stream
        ? await f.serve().stream(asked, f.peer, signal, async () => {})
        : await f.serve().respond(asked, f.peer, signal);
      assert.equal(error, undefined);
      assert.ok(result);
      assert.deepEqual(result.toolCalls, [FIRST_CALL]);
      const { inputTokens, cachedInputTokens } = result.usage;
      assert.equal(cachedInputTokens, reads ?? inputTokens);
      assert.equal(
        String(BUDGET - remaining(f.credit)),
        String(chargeUsageV2(result.usage, f.request.quote.offer.prices)),
      );
      const report = posted.mock.calls.find(
        ({ arguments: [path] }) => path === FREE_CREDIT.reportPath,
      )?.arguments[1];
      assert.ok(report && typeof report === 'object');
      assert.equal(Reflect.get(report, 'cachedInputTokens'), cachedInputTokens);
    }
  });
