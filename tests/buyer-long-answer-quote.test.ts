import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { FREE_BUYER } from '@gyblos/buyer/constants';
import { createLongAnswerRefusals } from '@gyblos/buyer/long-answer';
import { LONG_ANSWER } from '@gyblos/buyer/long-answer-constants';
import {
  selectVerifiedBuyerQuote,
  type VerifiedSelectionDependencies,
} from '@gyblos/buyer/selection';
import { questionMaximumAtomic } from '@gyblos/core/pricing-v2';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import {
  CONTROL_CODES,
  CONTROL_DOMAINS,
  MODEL_IDS,
  REASONING_LEVELS,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';
import {
  controlRequestDigest,
  parseControlQuery,
} from '@gyblos/protocol/control-requests';
import { signingBytes } from '@gyblos/protocol/signing';

import { selectionFixture } from './support/buyer-selection';
import { olderSeller } from './support/older-seller';

const LONGEST = BATCH_CHANNEL.maxOutputTokens;
const STANDARD = BATCH_CHANNEL.standardOutputTokens;
const INPUT_TOKENS = 900;
const LISTED = {
  modelId: MODEL_IDS.GPT_OSS_20B,
  contextTokens: 131_072,
  inputAtomicPerMtok: '290000',
  outputAtomicPerMtok: '1450000',
};
const PLENTY = '1000000000';
type Asked = { maxTokens: number; maxAtomic: string; longAnswer?: true };

async function buyerOf(
  t: TestContext,
  {
    older = false,
    maxTokens = LONGEST,
    maxAtomic = PLENTY,
    openAtomic,
    keyAtomic,
    reasoning = REASONING_LEVELS.OFF,
  }: {
    older?: boolean;
    maxTokens?: number;
    maxAtomic?: string;
    openAtomic?: string;
    keyAtomic?: string;
    reasoning?: ReasoningLevel;
  } = {},
) {
  const run = await selectionFixture(
    false,
    (context) => ({
      ...context,
      models: context.models.map((model) => ({
        ...model,
        reasoning: [reasoning],
      })),
    }),
    older ? olderSeller() : undefined,
    LISTED,
  );
  t.after(() => run.wire.close());
  const asked: Asked[] = [];
  const request = run.client.requestOffer.bind(run.client);
  run.client.requestOffer = async (...args) => {
    asked.push(args[0]);
    return request(...args);
  };
  const failures: unknown[] = [];
  const dependencies: VerifiedSelectionDependencies = {
    ...run.dependencies,
    longRefusals: createLongAnswerRefusals(),
    onSellerFailure: (failure) => failures.push(failure),
  };
  const select = async (now = run.dependencies.now) => {
    const result = await selectVerifiedBuyerQuote(
      {
        ...run.config,
        request: {
          ...run.config.request,
          reasoning,
          maxTokens: STANDARD,
          maxAtomic,
        },
        question: {
          maxTokens,
          inputTokens: () => Promise.resolve(INPUT_TOKENS),
          ...(openAtomic !== undefined && {
            openAtomic: () => Promise.resolve(openAtomic),
          }),
          ...(keyAtomic !== undefined && { keyAtomic: () => keyAtomic }),
        },
      },
      { ...dependencies, now },
    );
    assert.ok(result.ok);
    return result.winner.quote.offer;
  };
  const cost = (tokens: number) =>
    questionMaximumAtomic(
      INPUT_TOKENS,
      tokens,
      run.config.request.priceCeilings,
      PLENTY,
    );
  return { asked, failures, select, cost, run };
}

void test('a question that asks for 32,768 tokens gets a quote for them, reserved at the listed price', async (t) => {
  const buyer = await buyerOf(t);
  const offer = await buyer.select();
  assert.equal(offer.maxTokens, LONGEST);
  assert.equal(offer.maxAtomic, buyer.cost(LONGEST));
  assert.equal(buyer.asked.length, 1);
  assert.equal(buyer.asked[0]?.longAnswer, true);
});

void test('a question with reasoning gets the same long answer, shortened to what its channel holds', async (t) => {
  const { LOW } = REASONING_LEVELS;
  const buyer = await buyerOf(t, { reasoning: LOW });
  const offer = await buyer.select();
  assert.equal(offer.reasoning, LOW);
  assert.equal(offer.maxTokens, LONGEST);
  assert.equal(offer.maxAtomic, buyer.cost(LONGEST));
  const openAtomic = String(BigInt(buyer.cost(STANDARD)) + 1n);
  const short = await buyerOf(t, { reasoning: LOW, openAtomic });
  assert.equal((await short.select()).maxAtomic, openAtomic);
  for (const little of [
    { openAtomic: '1' },
    { keyAtomic: '1' },
    { maxTokens: STANDARD },
  ]) {
    const poor = await buyerOf(t, { reasoning: LOW, ...little });
    assert.equal((await poor.select()).maxTokens, STANDARD);
  }
});

void test('a question within 4,096 tokens sends the request an older seller already reads', async (t) => {
  const buyer = await buyerOf(t, { older: true, maxTokens: STANDARD });
  const offer = await buyer.select();
  assert.equal(offer.maxTokens, STANDARD);
  assert.equal(offer.maxAtomic, buyer.cost(STANDARD));
  assert.equal(buyer.asked.length, 1);
  assert.equal(Object.hasOwn(buyer.asked[0]!, 'longAnswer'), false);
});

void test('an older seller quotes 4,096 on the second ask, is not blamed, and is remembered', async (t) => {
  const buyer = await buyerOf(t, { older: true });
  const offer = await buyer.select();
  assert.equal(offer.maxTokens, STANDARD);
  assert.equal(offer.maxAtomic, buyer.cost(STANDARD));
  assert.deepEqual(
    buyer.asked.map(({ longAnswer }) => longAnswer),
    [true, undefined],
  );
  assert.deepEqual(buyer.failures, []);
  const { nodeId } = buyer.run.config.sellers[0]!;
  assert.equal(buyer.run.dependencies.stats.get(nodeId)?.failures ?? 0, 0);
  await buyer.select();
  assert.equal(buyer.asked.length, 3);
  assert.equal(buyer.asked[2]?.longAnswer, undefined);
});

void test('a remembered seller is asked for a long answer again after the memory ends', () => {
  const refusals = createLongAnswerRefusals();
  refusals.add('seller', 0);
  assert.equal(refusals.has('seller', LONG_ANSWER.refusalMs - 1), true);
  assert.equal(refusals.has('other', 0), false);
  assert.equal(refusals.has('seller', LONG_ANSWER.refusalMs), false);
});

void test("the person's limit per answer bounds the long quote", async (t) => {
  const limit = '2000';
  const buyer = await buyerOf(t, { maxAtomic: limit });
  assert.equal((await buyer.select()).maxAtomic, limit);
});

void test('a long quote reserves no more than the open channel holds, nor less than a standard answer', async (t) => {
  const shared = await buyerOf(t);
  const middle = String(
    (BigInt(shared.cost(STANDARD)) + BigInt(shared.cost(LONGEST))) / 2n,
  );
  for (const [openAtomic, expected] of [
    [middle, middle],
    ['1', shared.cost(STANDARD)],
    [PLENTY, shared.cost(LONGEST)],
  ] as const) {
    const buyer = await buyerOf(t, { openAtomic });
    assert.equal((await buyer.select()).maxAtomic, expected);
  }
});

void test('a long quote on a key with a limit leaves a standard answer for each other request at once', async (t) => {
  const shared = await buyerOf(t);
  const standard = BigInt(shared.cost(STANDARD));
  const others = standard * BigInt(FREE_BUYER.maxHttpRequests - 1);
  const middle = (standard + BigInt(shared.cost(LONGEST))) / 2n;
  for (const [left, maxTokens, maxAtomic] of [
    [others + middle, LONGEST, middle],
    [others + standard - 1n, STANDARD, standard],
    [standard, STANDARD, standard],
    [BigInt(PLENTY), LONGEST, BigInt(shared.cost(LONGEST))],
  ] as const) {
    const buyer = await buyerOf(t, { keyAtomic: String(left) });
    const offer = await buyer.select();
    assert.equal(offer.maxTokens, maxTokens);
    assert.equal(offer.maxAtomic, String(maxAtomic));
  }
});

void test('the long answer field is only `true`, and its signed request bytes are pinned', async () => {
  const vector: {
    request: { params: object };
    requestDigest: string;
    requestSigningHex: string;
  } = JSON.parse(
    await readFile(
      new URL(
        import.meta
          .resolve('@gyblos/protocol/vectors/control-v2-long-answer.json'),
      ),
      'utf8',
    ),
  );
  assert.deepEqual(parseControlQuery(vector.request), vector.request);
  assert.equal(
    await controlRequestDigest(vector.request),
    vector.requestDigest,
  );
  assert.equal(
    Buffer.from(signingBytes(CONTROL_DOMAINS.REQUEST, vector.request)).toString(
      'hex',
    ),
    vector.requestSigningHex,
  );
  for (const longAnswer of [false, 'true', 1, null])
    assert.throws(
      () =>
        parseControlQuery({
          ...vector.request,
          params: { ...vector.request.params, longAnswer },
        }),
      { code: CONTROL_CODES.INVALID },
    );
});
