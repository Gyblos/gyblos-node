import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { chargeV2 } from '@gyblos/core/pricing-v2';
import { createDeclaredEstimate } from '@gyblos/node/declared-estimate';
import { DECLARED_METER, recountedMeter } from '@gyblos/node/free-meter';
import {
  CONTROL_METERING_MODES,
  REQUEST_OPTIONS,
} from '@gyblos/protocol/constants';
import type { InferenceOfferV2 } from '@gyblos/protocol/control-types';
import type { Engine, RunningUsage } from '@gyblos/protocol/engine';
import type { InferenceBuildInput } from '@gyblos/protocol/inference';
import { TOOL_CALLS_DONE, type ToolCall } from '@gyblos/protocol/tools';

import { blockProduct, blockTestMeter } from './support/batch-block-product';
import {
  DECLARED,
  PRICES,
  useDeclaredModel,
} from './support/batch-declared-seller';
import { BUDGET, remaining } from './support/free-credits-usage-helpers';
import { freeSellerFixture, freeSellerSignal } from './support/free-seller';
import {
  FIRST_CALL,
  INTRO,
  LIMA,
  ONE,
  TOOLS,
  twoCallEngine,
  UTC,
} from './support/two-call-stream';
import { welcomeFixture } from './support/welcome-spending';

const ASKED = [REQUEST_OPTIONS.PARALLEL_TOOL_CALLS];
const ESTIMATED_INPUT = 8;
const FIRST_CALL_ONLY = Math.floor(('get_time' + UTC).length / 5);
const TEXT_AND_FIRST_CALL = Math.floor((INTRO + 'get_time' + UTC).length / 5);
const COUNTED = TEXT_AND_FIRST_CALL + 1;
const letters = (text: string, calls: readonly ToolCall[] = []) =>
  calls.reduce(
    (sum, call) => sum + call.name.length + call.arguments.length,
    text.length,
  );
const TOOL_METER = {
  ...blockTestMeter,
  output: (text: string, calls?: readonly ToolCall[]) => letters(text, calls),
};
const RECOUNTED: Partial<InferenceOfferV2> = {
  maxTokens: 100,
  maxAtomic: '1000',
  prices: PRICES,
};

type Product = Awaited<ReturnType<typeof blockProduct>>;
const asking = (f: Product): InferenceBuildInput => ({
  messages: f.offers.input.messages,
  maxTokens: 100,
  tools: TOOLS,
  options: ONE,
});

function serve(f: Product, generate: Engine['generate']) {
  f.offers.live.engine.supportsTools = () => true;
  f.offers.generate(generate);
}
function paidOnBothSides(f: Product, input: number, output: number) {
  const paid = String(chargeV2({ input, output }, PRICES));
  for (const side of [f.f.buyer, f.f.seller()]) {
    assert.equal(side.snapshot().cumulativeAtomic, paid);
    assert.equal(side.snapshot().reservedAtomic, '0');
  }
}

async function declaredProduct(t: TestContext) {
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
  return f;
}

for (const perConnection of [false, true])
  void test(`a recounted offer is paid for the text and the first call only (block channel: ${perConnection})`, async (t) => {
    const f = await blockProduct({
      ...(perConnection
        ? { perConnection, blockTargetTokens: 64 }
        : { blocks: false }),
      meter: TOOL_METER,
      depositAtomic: '100000',
      offer(offers) {
        Object.assign(offers.live.offer, { prices: PRICES });
      },
    });
    t.after(f.close);
    f.offers.live.meter = recountedMeter(TOOL_METER);
    const { engine, stream } = twoCallEngine();
    serve(f, engine.generate);
    const shown: string[] = [];
    const result = await f.buyer.execute(
      await f.offers.quote(1, { ...RECOUNTED, options: ASKED }),
      asking(f),
      undefined,
      async (text) => {
        shown.push(text);
      },
    );
    assert.deepEqual(result.toolCalls, [FIRST_CALL]);
    assert.equal(result.finishReason, TOOL_CALLS_DONE);
    assert.equal(shown.join(''), INTRO);
    assert.equal(stream.cancelled, true);
    paidOnBothSides(f, 2, letters(INTRO, [FIRST_CALL]));
  });

for (const [name, text, output, reported] of [
  ['text and the first call', INTRO, TEXT_AND_FIRST_CALL, undefined],
  ['the first call alone', '', FIRST_CALL_ONLY, undefined],
  [
    'the provider count so far and the first call',
    INTRO,
    6 + FIRST_CALL_ONLY,
    { inputTokens: 40, outputTokens: 6 },
  ],
] as const satisfies readonly (readonly [
  string,
  string,
  number,
  RunningUsage | undefined,
])[])
  void test(`a declared offer is paid for ${name}, and does not learn from it`, async (t) => {
    const f = await declaredProduct(t);
    const estimate = createDeclaredEstimate();
    const learned = t.mock.method(estimate, 'learn');
    f.offers.live.estimate = estimate;
    const { engine, stream } = twoCallEngine(text);
    serve(f, (input) =>
      engine.generate({
        ...input,
        onText: async (delta) => {
          await input.onText?.(delta);
          if (reported) input.onRunningUsage?.(reported);
        },
      }),
    );
    const result = await f.buyer.execute(
      await f.offers.quote(1, { ...DECLARED, options: ASKED }),
      asking(f),
    );
    assert.equal(result.text, text);
    assert.deepEqual(result.toolCalls, [FIRST_CALL]);
    assert.equal(stream.cancelled, true);
    assert.equal(learned.mock.callCount(), 0);
    paidOnBothSides(f, reported?.inputTokens ?? ESTIMATED_INPUT, output);
  });

void test('the size of the second call never changes a declared bill', async (t) => {
  const bills: string[] = [];
  for (const second of ['', LIMA, `{"zone":"${'x'.repeat(4000)}"}`]) {
    const f = await declaredProduct(t);
    const { engine } = twoCallEngine(INTRO, second);
    serve(f, engine.generate);
    await f.buyer.execute(
      await f.offers.quote(1, { ...DECLARED, options: ASKED }),
      asking(f),
    );
    bills.push(f.f.buyer.snapshot().cumulativeAtomic);
  }
  assert.equal(new Set(bills).size, 1, bills.join());
});

for (const streamed of [true, false]) {
  void test(`a free declared offer delivers the first call with an estimated count, and does not learn from it (streamed: ${streamed})`, async (t) => {
    const f = await freeSellerFixture(
      { dailyTokenCap: 10_000, perBuyerCap: 10_000 },
      { meter: DECLARED_METER, tools: true },
    );
    const { params } = f.source.request;
    params.options = ASKED;
    f.source.context.models = f.source.context.models.map((model) => ({
      ...model,
      options: ASKED,
    }));
    const learned = createDeclaredEstimate();
    const learning = t.mock.method(learned, 'learn');
    f.options.estimate = learned;
    const { engine, stream } = twoCallEngine();
    f.options.engine.generate = engine.generate;
    const request = await f.request(1, params.buyerNodeId, {
      tools: TOOLS,
      maxTokens: 100,
    });
    const asked = { ...request, input: { ...request.input, options: ONE } };
    const response = streamed
      ? await f.service.stream(
          asked,
          params.buyerNodeId,
          freeSellerSignal(),
          async () => {},
        )
      : await f.service.respond(asked, params.buyerNodeId, freeSellerSignal());
    assert.equal(response.error, undefined);
    assert.deepEqual(response.result?.toolCalls, [FIRST_CALL]);
    assert.equal(response.result?.usage.outputTokens, TEXT_AND_FIRST_CALL);
    assert.equal(stream.cancelled, true);
    assert.equal(learning.mock.callCount(), 0);
  });

  for (const [thinks, tokens] of [
    [false, COUNTED],
    [true, TEXT_AND_FIRST_CALL],
  ] as const)
    void test(`signup credit spends the count the provider gave when the first call ended, ${thinks ? 'unless it holds hidden thinking' : 'when it holds only the answer'} (streamed: ${streamed})`, async () => {
      const f = await welcomeFixture(false, false, true, ASKED);
      f.live.meter = DECLARED_METER;
      const { engine } = twoCallEngine(INTRO, LIMA, [6, COUNTED, 40]);
      f.live.engine = {
        ...engine,
        generate: async (input) => ({
          ...(await engine.generate(input)),
          ...(thinks && { reasoning: INTRO }),
        }),
      };
      const asked = {
        ...f.request,
        input: { ...f.request.input, tools: TOOLS, options: ONE },
      };
      const { signal } = new AbortController();
      const offers = f.serve();
      const { result } = streamed
        ? await offers.stream(asked, f.peer, signal, async () => {})
        : await offers.respond(asked, f.peer, signal);
      assert.deepEqual(result?.toolCalls, [FIRST_CALL]);
      assert.equal(result.usage.outputTokens, tokens);
      const { inputTokens: input } = result.usage;
      assert.equal(
        BUDGET - remaining(f.credit),
        Number(chargeV2({ input, output: tokens }, f.prices)),
      );
    });

  void test(`signup credit spends the text and the first call only (streamed: ${streamed})`, async () => {
    const {
      serve: seller,
      request,
      peer,
      live,
      credit,
      prices,
    } = await welcomeFixture(false, false, true, ASKED);
    live.meter = DECLARED_METER;
    const { engine, stream } = twoCallEngine();
    live.engine = {
      ...engine,
      generate: async (input) => {
        input.onRunningUsage?.({ inputTokens: 5, outputTokens: 60 });
        const result = await engine.generate(input);
        return { ...result, reasoning: INTRO.repeat(4) };
      },
    };
    const asked = {
      ...request,
      input: { ...request.input, tools: TOOLS, options: ONE },
    };
    const offers = seller();
    const response = streamed
      ? await offers.stream(
          asked,
          peer,
          new AbortController().signal,
          async () => {},
        )
      : await offers.respond(asked, peer, new AbortController().signal);
    assert.deepEqual(response.error, undefined);
    assert.deepEqual(response.result?.toolCalls, [FIRST_CALL]);
    assert.equal(stream.cancelled, true);
    const usage = response.result!.usage;
    assert.equal(usage.outputTokens, TEXT_AND_FIRST_CALL);
    assert.equal(usage.inputTokens, 5);
    assert.equal(
      BUDGET - remaining(credit),
      Number(
        chargeV2(
          { input: usage.inputTokens, output: usage.outputTokens },
          prices,
        ),
      ),
    );
  });
}
