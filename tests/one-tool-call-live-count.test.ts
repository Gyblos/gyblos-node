import assert from 'node:assert/strict';
import { test } from 'node:test';

import { chargeV2 } from '@gyblos/core/pricing-v2';
import { textTokenBounds } from '@gyblos/core/text-tokens';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import { createDeclaredEstimate } from '@gyblos/node/declared-estimate';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import { runningUsage, uncountedAnswer } from '@gyblos/node/stopped-generation';
import {
  CONTROL_METERING_MODES,
  REQUEST_OPTIONS,
} from '@gyblos/protocol/constants';

import { blockProduct } from './support/batch-block-product';
import {
  DECLARED,
  PRICES,
  useDeclaredModel,
} from './support/batch-declared-seller';
import {
  FIRST_CALL,
  INTRO,
  LIMA,
  ONE,
  openAiCall,
  openAiEnd,
  sse,
  streamed,
  TOOLS,
  UTC,
} from './support/two-call-stream';

const TEXT = 6;
const CALL = 14;
const CALL_ESTIMATE = Math.floor(('get_time' + UTC).length / 5);
const HELD = textTokenBounds(INTRO + 'get_time' + UTC).likely;
const COUNTS = [
  ['only the text', TEXT, TEXT + CALL_ESTIMATE, TEXT],
  ['the first call it still holds', TEXT + CALL, HELD, TEXT],
  ['both calls it still holds', TEXT + 2 * CALL, HELD, TEXT],
] as const;

for (const [counted, tokens, billed] of COUNTS)
  void test(`a live count of ${counted} never bills the first call twice`, async (t) => {
    const f = await blockProduct({
      blocks: false,
      declared: true,
      depositAtomic: '100000',
      offer(offers) {
        offers.live.meter = DECLARED_METER;
        offers.live.meteringMode = CONTROL_METERING_MODES.DECLARED;
        useDeclaredModel(offers);
        Object.assign(offers.live.offer, { prices: PRICES });
      },
    });
    t.after(f.close);
    const { respond } = streamed([
      sse({
        choices: [{ index: 0, delta: { content: INTRO }, finish_reason: null }],
        usage: { prompt_tokens: 40, completion_tokens: tokens },
      }),
      openAiCall(0, 'a', UTC),
      openAiCall(1, 'b', LIMA),
      ...openAiEnd(),
    ]);
    const engine = createOpenAiEngine(
      {
        base: 'http://127.0.0.1:9/v1',
        model: 'm',
        contextTokens: 8192,
        recountable: false,
      },
      async () => respond(),
    );
    f.offers.live.engine.supportsTools = () => true;
    f.offers.generate(engine.generate);
    const { usage, toolCalls } = await f.buyer.execute(
      await f.offers.quote(1, {
        ...DECLARED,
        options: [REQUEST_OPTIONS.PARALLEL_TOOL_CALLS],
      }),
      {
        messages: f.offers.input.messages,
        maxTokens: 100,
        tools: TOOLS,
        options: ONE,
      },
    );
    assert.deepEqual(toolCalls, [FIRST_CALL]);
    assert.deepEqual(usage, {
      inputTokens: 40,
      outputTokens: billed,
    });
    const paid = String(chargeV2({ input: 40, output: billed }, PRICES));
    for (const side of [f.f.buyer, f.f.seller()])
      assert.equal(side.snapshot().cumulativeAtomic, paid);
  });

for (const [counted, tokens, billed, textOnly] of COUNTS)
  void test(`after reasoning, a live count of ${counted} never bills the first call twice`, () => {
    const running = runningUsage(() => ({ text: '', reasoning: INTRO }));
    const live = {
      estimate: createDeclaredEstimate(),
      model: { contextTokens: 8192 },
    };
    const input = {
      messages: [{ role: 'user' as const, content: 'hello' }],
      maxTokens: 100,
      tools: TOOLS,
      options: ONE,
    };
    running.onRunningUsage({ outputTokens: tokens });
    const { usage } = uncountedAnswer(live, input, running);
    const answer = { text: '', reasoning: INTRO };
    const outputs = [[FIRST_CALL], undefined].map(
      (toolCalls) => usage({ ...answer, toolCalls })?.outputTokens,
    );
    assert.deepEqual(outputs, [billed, textOnly]);
  });
