import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import {
  boundDeclaredUsage,
  declaredCharge,
  verifyDeclaredUsage,
} from '@gyblos/node/declared-usage';
import { batchChannelResponse } from '@gyblos/protocol/batch-channel';
import {
  CACHE_USAGE_OPTION,
  CONTROL_CODES,
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';
import {
  parseExecutionResult,
  wireExecutionResult,
} from '@gyblos/protocol/execution-wire';
import { InferenceError } from '@gyblos/protocol/inference';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { DECLARED, declaredSeller } from './support/batch-declared-seller';
import { batchPrepareFixture } from './support/batch-prepare';
import { batchStreamFixture } from './support/batch-stream-fixture';

const prices = {
  inputAtomicPerMtok: '8000000',
  cachedInputAtomicPerMtok: '2000000',
  outputAtomicPerMtok: '8000000',
};
const input = {
  messages: [{ role: FREE_CHAT_ROLES.USER, content: 'test' }],
  maxTokens: 10,
};
const answer = (cachedInputTokens: number, inputTokens = 2) => ({
  text: 'ok!',
  usage: { inputTokens, outputTokens: 3, cachedInputTokens },
  finishReason: ENGINE_DONE_REASONS.STOP,
});

void test('the execution terminal preserves an authorized cache count including zero and omits private reasoning counts', () => {
  for (const cached of [0, 1, 2]) {
    const result = answer(cached);
    const wire = wireExecutionResult({
      ...result,
      usage: { ...result.usage, reasoningTokens: 1 },
    });
    assert.deepEqual(wire, result);
    assert.deepEqual(parseExecutionResult(wire, { cacheUsage: true }), result);
    assert.throws(() => parseExecutionResult(wire), {
      code: CONTROL_CODES.INVALID,
    });
  }
});

void test('a paid terminal cannot add a cached count to a quote without the signed option', async () => {
  const { request, value, bill } = await batchStreamFixture();
  await assert.rejects(
    batchChannelResponse(request, {
      value: { ...value, usage: { ...value.usage, cachedInputTokens: 0 } },
      bill,
    }),
    { code: SESSION_CODES.INVALID },
  );
});

void test('the execution terminal rejects invalid cached input even with a cache price', () => {
  for (const cached of [-1, 0.5, 3, NaN]) {
    assert.throws(
      () => parseExecutionResult(answer(cached), { cacheUsage: true }),
      {
        code: CONTROL_CODES.INVALID,
      },
    );
    assert.throws(
      () => verifyDeclaredUsage(input, answer(cached)),
      InferenceError,
    );
  }
});

void test('declared cache discounts survive seller bounds and buyer checks with a single charge cap', () => {
  const usage = boundDeclaredUsage(input, answer(1));
  assert.deepEqual(usage, answer(1).usage);
  assert.deepEqual(verifyDeclaredUsage(input, answer(1)), usage);
  assert.equal(declaredCharge(usage, { prices, maxAtomic: '200' }), '34');
  assert.equal(declaredCharge(usage, { prices, maxAtomic: '33' }), '33');
  const adjusted = boundDeclaredUsage(input, answer(9_999, 10_000));
  assert.ok(adjusted && adjusted.inputTokens < 9_999);
  assert.equal(adjusted.cachedInputTokens, adjusted.inputTokens);
  const billed = { ...answer(0), usage: adjusted };
  assert.deepEqual(verifyDeclaredUsage(input, billed), adjusted);
});

async function session(t: TestContext, declared = false) {
  const fixture = await batchPrepareFixture();
  t.after(fixture.close);
  const { offers, buyer } = fixture;
  if (declared) declaredSeller(3)(offers);
  const quote = (id: number) =>
    offers.quote(id, {
      ...(declared ? DECLARED : {}),
      options: [CACHE_USAGE_OPTION],
      prices,
    });
  const execute = async (
    id: number,
    cached: number,
    priced = true,
    negotiated = true,
  ) => {
    const value = answer(cached);
    offers.generate(async () => ({
      ...value,
      usage: {
        ...value.usage,
        totalDurationNs: 0,
        loadDurationNs: 0,
        inputDurationNs: 0,
        outputDurationNs: 0,
      },
    }));
    return buyer.execute(
      priced
        ? await quote(id)
        : await offers.quote(
            id,
            negotiated ? { options: [CACHE_USAGE_OPTION] } : {},
          ),
      offers.input,
    );
  };
  return { fixture, execute };
}

for (const declared of [false, true]) {
  void test(`a ${declared ? 'declared' : 'recounted'} session approves only the discounted usage on a cache hit`, async (t) => {
    const { fixture, execute } = await session(t, declared);
    const hit = await execute(1, 1);
    assert.deepEqual(hit.usage, answer(1).usage);
    assert.equal(fixture.rig.buyer.snapshot().cumulativeAtomic, '34');
    const miss = await execute(2, 0);
    assert.deepEqual(miss.usage, answer(0).usage);
    assert.equal(fixture.session.snapshot().cumulativeAtomic, '74');
    assert.equal(fixture.rig.buyer.snapshot().cumulativeAtomic, '74');
    assert.equal(fixture.rig.buyer.snapshot().reservedAtomic, '0');
  });
}

void test('an old quote omits cache data and a misreported cache count cannot change the ordinary charge', async (t) => {
  const { fixture, execute } = await session(t);
  for (const result of [await execute(1, 1, false, false), await execute(2, 3)])
    assert.deepEqual(result.usage, { inputTokens: 2, outputTokens: 3 });
  assert.equal(fixture.rig.buyer.snapshot().cumulativeAtomic, '80');
});

void test('a negotiated quote at ordinary prices reports cache reads without a discount', async (t) => {
  const { fixture, execute } = await session(t);
  assert.deepEqual((await execute(1, 1, false)).usage, answer(1).usage);
  assert.equal(fixture.rig.buyer.snapshot().cumulativeAtomic, '40');
});

void test('a substituted cache count that disagrees with the bill is never approved', async (t) => {
  const { fixture, execute } = await session(t);
  fixture.replied(async (result) => {
    if ('bill' in result) result.value.usage.cachedInputTokens = 2;
    return result;
  });
  await assert.rejects(execute(1, 1), { code: SESSION_CODES.UNVERIFIED });
  assert.equal(fixture.rig.buyer.snapshot().cumulativeAtomic, '0');
  assert.equal(fixture.session.snapshot().cumulativeAtomic, '0');
  assert.equal(fixture.offers.generations(), 1);
});
