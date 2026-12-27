import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DeclinedChannelRequest } from '@gyblos/node/batch-buyer';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import {
  ENGINE_DONE_REASONS,
  ENGINE_ERROR_CODES,
  FREE_EXECUTION_CODES,
  REQUEST_OPTIONS,
  type EngineDoneReason,
} from '@gyblos/protocol/constants';
import {
  EngineError,
  type EngineInput,
  type EngineResult,
} from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import type { RequestOptions } from '@gyblos/protocol/request-options';

import { blockProduct } from './support/batch-block-product';
import { DECLARED, declaredSeller } from './support/batch-declared-seller';
import { BUDGET, remaining } from './support/free-credits-usage-helpers';
import { welcomeFixture } from './support/welcome-spending';

const NAMES = [REQUEST_OPTIONS.JSON_OBJECT, REQUEST_OPTIONS.JSON_SCHEMA];
const SCHEMA = JSON.stringify({
  type: 'object',
  description: 'Synthetic form. '.repeat(100),
});
const FORMATS = {
  json_object: { response_format: { type: 'json_object' } },
  json_schema: {
    response_format: {
      type: 'json_schema',
      name: 'form',
      schema: SCHEMA,
      strict: true,
    },
  },
} satisfies Record<string, RequestOptions>;
const refused = async (): Promise<never> => {
  throw new EngineError(ENGINE_ERROR_CODES.REJECTED);
};
const failureOf = (run: Promise<unknown>): Promise<unknown> =>
  run.then(
    () => undefined,
    (error: unknown) => error,
  );

for (const [mode, setup] of [
  ['with blocks', { blocks: true }],
  ['without blocks', { blocks: false }],
  [
    'on a declared offer',
    {
      blocks: false,
      offer: declaredSeller(4),
      declared: true,
      depositAtomic: '10000',
    },
  ],
] as const)
  void test(`a paid answer ${mode} carries the format to the engine and is not charged when it refuses it`, async (t) => {
    const f = await blockProduct(setup);
    t.after(f.close);
    f.offers.live.offer = { ...f.offers.live.offer, options: NAMES };
    const terms = 'declared' in setup ? { ...DECLARED, maxAtomic: '1000' } : {};
    let index = 0;
    const ask = async (options?: RequestOptions) =>
      f.buyer.execute(
        await f.offers.quote(++index, {
          ...terms,
          ...(options ? { options: NAMES } : {}),
        }),
        { ...f.offers.input, ...(options ? { options } : {}) },
      );
    f.offers.generate(refused);
    for (const options of Object.values(FORMATS)) {
      const failure = await failureOf(ask(options));
      assert.ok(failure instanceof DeclinedChannelRequest);
      assert.equal(failure.code, PAID_EXECUTION_CODES.UNSUPPORTED);
    }
    assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
    assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '0');
    const received: unknown[] = [];
    f.offers.generate(async (input) => {
      received.push(input.options);
      await input.onText?.('aa ');
      return {
        text: 'aa ',
        finishReason: ENGINE_DONE_REASONS.LENGTH,
        usage: usageOf(7, 1),
      };
    });
    for (const options of Object.values(FORMATS)) await ask(options);
    assert.deepEqual(received, Object.values(FORMATS));
    assert.ok(BigInt(f.f.buyer.snapshot().cumulativeAtomic) > 0n);
  });

const usageOf = (inputTokens: number, outputTokens: number) => ({
  inputTokens,
  outputTokens,
  totalDurationNs: 0,
  loadDurationNs: 0,
  inputDurationNs: 0,
  outputDurationNs: 0,
});

void test('a declared bill charges the input of the schema and the buyer accepts it', async (t) => {
  const f = await blockProduct({
    blocks: false,
    offer: declaredSeller(4),
    declared: true,
    depositAtomic: '10000',
  });
  t.after(f.close);
  f.offers.live.offer = { ...f.offers.live.offer, options: NAMES };
  const counted = Math.ceil(SCHEMA.length / 4);
  f.offers.generate(async (input) => {
    await input.onText?.('{"a":1}');
    return {
      text: '{"a":1}',
      finishReason: ENGINE_DONE_REASONS.STOP,
      usage: usageOf(counted, 4),
    };
  });
  const options = FORMATS.json_schema;
  const quote = await f.offers.quote(1, {
    ...DECLARED,
    maxAtomic: '1000',
    options: NAMES,
  });
  const answer = await f.buyer.execute(quote, { ...f.offers.input, options });
  assert.equal(answer.usage.inputTokens, counted);
  assert.equal(
    f.f.buyer.snapshot().cumulativeAtomic,
    f.f.seller().snapshot().cumulativeAtomic,
  );
});

async function credit(
  options: RequestOptions,
  generate: (input: EngineInput) => Promise<EngineResult>,
) {
  const f = await welcomeFixture(false, false, false, NAMES);
  const { live, request, peer } = f;
  live.meter = DECLARED_METER;
  live.offer = { ...live.offer, options: NAMES };
  live.engine.generate = generate;
  const response = await f
    .serve()
    .respond(
      { ...request, input: { ...request.input, maxTokens: 100, options } },
      peer,
      new AbortController().signal,
    );
  return { response, spent: BUDGET - remaining(f.credit) };
}
const answer =
  (inputTokens: number, finishReason: EngineDoneReason) =>
  async (): Promise<EngineResult> => ({
    text: '{"a":',
    finishReason,
    usage: usageOf(inputTokens, 5),
  });

void test('free signup credit pays the schema as input and gives back a refused format', async () => {
  const schema = JSON.stringify({ description: 'Synthetic. '.repeat(32) });
  const options: RequestOptions = {
    response_format: { type: 'json_schema', name: 'form', schema },
  };
  const { response, spent } = await credit(options, refused);
  assert.equal(response.error?.code, FREE_EXECUTION_CODES.UNSUPPORTED);
  assert.equal(spent, 0);
  const counted = Math.ceil(schema.length / 4);
  const served = await credit(
    options,
    answer(counted, ENGINE_DONE_REASONS.LENGTH),
  );
  assert.equal(served.response.result?.usage.inputTokens, counted);
  assert.equal(served.response.result?.finishReason, 'length');
  assert.ok(served.spent >= counted);
});
