import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import {
  fittedSessionAnswer,
  recountSessionInput,
} from '@gyblos/core/session-input';
import {
  prepareInference,
  verifyInferenceUsage,
} from '@gyblos/inference/conversation';
import { createDeclaredEstimate } from '@gyblos/node/declared-estimate';
import {
  boundDeclaredUsage,
  declaredInputAboveCeiling,
  overbilledKind,
  verifyDeclaredUsage,
} from '@gyblos/node/declared-usage';
import { DECLARED_METER, recountedMeter } from '@gyblos/node/free-meter';
import {
  batchRequestMs,
  requiresAgentLimits,
} from '@gyblos/protocol/batch-channel';
import {
  CONTROL_METERING_MODES,
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { ChatTokenizer } from '@gyblos/protocol/engine';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import { countedTools } from '@gyblos/protocol/request-options';

type Input = FreeExecutionBuildInput;
const vector: {
  execution: { quote: SignedOfferV2; input: Pick<Input, 'tools'> };
} = JSON.parse(
  await readFile(
    new URL(
      import.meta
        .resolve('@gyblos/protocol/vectors/request-options-json-v1.json'),
    ),
    'utf8',
  ),
);
const LONG_SCHEMA = JSON.stringify({
  type: 'object',
  properties: Object.fromEntries(
    Array.from({ length: 880 }, (_, index) => [
      `field_${index}`,
      { type: 'string', description: `Synthetic field number ${index}` },
    ]),
  ),
});
const asked: Input = {
  messages: [{ role: FREE_CHAT_ROLES.USER, content: 'Synthetic question' }],
  maxTokens: 100,
};
const withSchema: Input = {
  ...asked,
  options: {
    response_format: { type: 'json_schema', name: 'form', schema: LONG_SCHEMA },
  },
};
const asTool: Input = {
  ...asked,
  tools: [{ name: 'form', parameters: LONG_SCHEMA }],
};
const answered = (inputTokens: number) => ({
  text: '{}',
  finishReason: ENGINE_DONE_REASONS.STOP,
  usage: { inputTokens, outputTokens: 1 },
});
const engine = { supportsTools: () => true };
const words = (text: string) => text.split(' ').length;
const tokenizer: ChatTokenizer = {
  count: words,
  input: words,
  chat: (messages, tools = []) =>
    messages.reduce((sum, message) => sum + words(message.content), 0) +
    tools.length * 1000,
  output: words,
};
const { quote } = vector.execution;
const offered = (meteringMode: SignedOfferV2['offer']['meteringMode']) => ({
  ...quote,
  offer: {
    ...quote.offer,
    meteringMode,
    options: ['json_schema'],
    maxTokens: 100,
    maxAtomic: '1000000',
    model: { ...quote.offer.model, contextTokens: 200_000 },
  },
});

void test('on a declared offer the schema counts as one more tool, for the quote, the limits and the bill', () => {
  const same = (measure: (input: Input) => unknown) => {
    assert.deepEqual(measure(withSchema), measure(asTool));
    assert.notDeepEqual(measure(withSchema), measure(asked));
  };
  const declared = offered(CONTROL_METERING_MODES.DECLARED);
  same(
    (input) => recountSessionInput(declared, input, DECLARED_METER).inputTokens,
  );
  same((input) =>
    fittedSessionAnswer(
      {
        ...declared.offer,
        maxTokens: 32_768,
        maxAtomic: '100000000',
        model: { ...declared.offer.model, contextTokens: 50_000 },
      },
      { ...input, maxTokens: 32_768 },
    ),
  );
  same((input) =>
    prepareInference(input, {
      engine,
      meter: DECLARED_METER,
      contextTokens: 200_000,
    }),
  );
  same((input) => createDeclaredEstimate().input(input));
  same((input) => boundDeclaredUsage(input, answered(1_000_000))?.inputTokens);
  same((input) => declaredInputAboveCeiling(input, answered(50_000)));
});

void test('an honest count that includes the schema is accepted and is not called inflated', () => {
  const honest = answered(Math.ceil(LONG_SCHEMA.length / 3));
  assert.deepEqual(
    boundDeclaredUsage(withSchema, honest)?.inputTokens,
    honest.usage.inputTokens,
  );
  assert.deepEqual(verifyDeclaredUsage(withSchema, honest), honest.usage);
  assert.equal(overbilledKind(withSchema, honest.usage, honest), undefined);
  assert.throws(() => verifyDeclaredUsage(asked, honest));
});

void test('a recounted offer never charges the schema, which its prompt does not hold', () => {
  const meter = recountedMeter(tokenizer);
  const options = { engine, meter, contextTokens: 200_000 };
  const plain = prepareInference(asked, options);
  assert.equal(prepareInference(withSchema, options), plain);
  assert.equal(prepareInference(asTool, options), plain + 1000);
  const recounted = offered(CONTROL_METERING_MODES.RECOUNTED);
  assert.equal(
    recountSessionInput(recounted, withSchema, tokenizer).inputTokens,
    plain,
  );
  assert.deepEqual(
    verifyInferenceUsage(withSchema, answered(plain), tokenizer),
    answered(plain).usage,
  );
});

void test('a request whose schema makes it long keeps the limits and the time of a long request', () => {
  const limits = (input: Input) => {
    const wire = {
      ...input,
      messages: [{ role: FREE_CHAT_ROLES.USER, content: 'x'.repeat(2_500) }],
      selection: quote.offer.selection,
      reasoning: quote.offer.reasoning,
    };
    return [requiresAgentLimits(wire), batchRequestMs(wire)];
  };
  assert.deepEqual(limits(withSchema), limits(asTool));
  assert.equal(limits(withSchema)[0], true);
  assert.equal(limits(asked)[0], false);
  assert.equal(countedTools(withSchema)?.length, 1);
});
