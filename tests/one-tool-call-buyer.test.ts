import assert from 'node:assert/strict';
import { test } from 'node:test';

import { verifyInferenceUsage } from '@gyblos/inference/conversation';
import { verifyDeclaredUsage } from '@gyblos/node/declared-usage';
import {
  FREE_CHAT_ROLES,
  FREE_EXECUTION,
  INFERENCE_CODES,
} from '@gyblos/protocol/constants';
import {
  freeExecutionDigest,
  matchFreeExecutionResponse,
} from '@gyblos/protocol/free-execution';
import type {
  InferenceBuildInput,
  InferenceResult,
} from '@gyblos/protocol/inference';
import { TOOL_CALLS_DONE } from '@gyblos/protocol/tools';

import { freeSellerFixture } from './support/free-seller';
import { FIRST_CALL, ONE, TOOLS } from './support/two-call-stream';

const ONE_CALL = [FIRST_CALL];
const TWO_CALLS = [FIRST_CALL, { ...FIRST_CALL, id: 'b' }];
const INPUT: InferenceBuildInput = {
  messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hello' }],
  maxTokens: 100,
  tools: TOOLS,
};
const answer = (toolCalls: InferenceResult['toolCalls']): InferenceResult => ({
  text: '',
  toolCalls,
  usage: { inputTokens: 5, outputTokens: 20 },
  finishReason: TOOL_CALLS_DONE,
});
const METER = {
  input: () => 5,
  chat: () => 5,
  count: () => 20,
  output: () => 20,
};
const asked = { ...INPUT, options: ONE };
const invalid = { code: INFERENCE_CODES.INVALID };

void test('a buyer that asked for one call does not sign for two, recounted or declared', () => {
  for (const verify of [
    (input: InferenceBuildInput, result: InferenceResult) =>
      verifyInferenceUsage(input, result, METER),
    verifyDeclaredUsage,
  ]) {
    assert.deepEqual(verify(INPUT, answer(TWO_CALLS)), answer([]).usage);
    assert.deepEqual(verify(asked, answer(ONE_CALL)), answer([]).usage);
    assert.throws(() => verify(asked, answer(TWO_CALLS)), invalid);
  }
});

void test('a buyer that asked for one call refuses a free answer with two', async () => {
  const f = await freeSellerFixture();
  const { params } = f.source.request;
  params.options = Object.keys(ONE);
  f.source.context.models = f.source.context.models.map((model) => ({
    ...model,
    options: ['parallel_tool_calls'],
  }));
  const plain = await f.request(1, params.buyerNodeId, { tools: TOOLS });
  const one = { ...plain, input: { ...plain.input, options: ONE } };
  const match = async (
    request: typeof plain,
    toolCalls: InferenceResult['toolCalls'],
  ) =>
    matchFreeExecutionResponse(
      {
        version: FREE_EXECUTION.version,
        requestId: request.requestId,
        requestDigest: await freeExecutionDigest(request),
        result: {
          ...answer(toolCalls),
          usage: { inputTokens: 5, outputTokens: 9 },
        },
      },
      request,
    );
  assert.equal((await match(plain, TWO_CALLS)).toolCalls?.length, 2);
  assert.equal((await match(one, ONE_CALL)).toolCalls?.length, 1);
  await assert.rejects(match(one, TWO_CALLS));
});
