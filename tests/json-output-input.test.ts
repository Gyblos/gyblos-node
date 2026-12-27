import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { tooLongForFree } from '@gyblos/buyer/input-size';
import {
  leastPaidInputTokens,
  reservedInputTokens,
} from '@gyblos/core/input-reserve';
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
  BATCH_CHANNEL,
  batchRequestMs,
  exceedsLongInput,
  requiresAgentLimits,
  requiresLongInput,
} from '@gyblos/protocol/batch-channel';
import {
  CONTROL_METERING_MODES,
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
  FREE_EXECUTION,
} from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { ChatTokenizer } from '@gyblos/protocol/engine';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import { countedTools } from '@gyblos/protocol/request-options';
import { TOOL_CHOICES } from '@gyblos/protocol/tools';

import { DECLARED_SELECTION } from './support/batch-declared-seller';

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

void test('on a declared offer the schema counts as one more tool, for the quote, the limits and the bill', async () => {
  const same = async (measure: (input: Input) => unknown) => {
    const counted = await measure(withSchema);
    assert.deepEqual(counted, await measure(asTool));
    assert.notDeepEqual(counted, await measure(asked));
  };
  const signed = offered(CONTROL_METERING_MODES.DECLARED);
  const declared = {
    ...signed,
    offer: { ...signed.offer, selection: DECLARED_SELECTION },
  };
  await same(
    async (input) =>
      (await recountSessionInput(declared, input, DECLARED_METER)).inputTokens,
  );
  await same((input) =>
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
  await same((input) =>
    prepareInference(input, {
      engine,
      meter: DECLARED_METER,
      contextTokens: 200_000,
    }),
  );
  await same((input) => createDeclaredEstimate().input(input));
  await same(
    (input) => boundDeclaredUsage(input, answered(1_000_000))?.inputTokens,
  );
  await same((input) => declaredInputAboveCeiling(input, answered(50_000)));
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

void test('a recounted offer never charges the schema, which its prompt does not hold', async () => {
  const meter = recountedMeter(tokenizer);
  const options = { engine, meter, contextTokens: 200_000 };
  const plain = prepareInference(asked, options);
  assert.equal(prepareInference(withSchema, options), plain);
  assert.equal(prepareInference(asTool, options), plain + 1000);
  const recounted = offered(CONTROL_METERING_MODES.RECOUNTED);
  assert.equal(
    (await recountSessionInput(recounted, withSchema, tokenizer)).inputTokens,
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

void test('a schema counts in what a declared question sets aside and in whether it is long', async () => {
  const filled = (input: Input, bytes: number): Input => ({
    ...input,
    messages: [{ role: FREE_CHAT_ROLES.USER, content: 'a '.repeat(bytes / 2) }],
  });
  const near = (limit: number) => limit - LONG_SCHEMA.length;
  const { standardInputBytes, inputBytes } = BATCH_CHANNEL;
  for (const input of [withSchema, asTool]) {
    assert.ok(requiresLongInput(filled(input, near(standardInputBytes))));
    assert.ok(exceedsLongInput(filled(input, near(inputBytes))));
    assert.ok(tooLongForFree(filled(input, near(FREE_EXECUTION.inputBytes))));
  }
  assert.ok(!requiresLongInput(filled(asked, near(standardInputBytes))));
  assert.ok(!exceedsLongInput(filled(asked, near(inputBytes))));
  assert.ok(!tooLongForFree(filled(asked, near(FREE_EXECUTION.inputBytes))));
  const long = near(standardInputBytes);
  assert.equal(
    await reservedInputTokens(filled(withSchema, long)),
    await reservedInputTokens(filled(asTool, long)),
  );
  assert.equal(
    await leastPaidInputTokens(filled(withSchema, long)),
    await reservedInputTokens(filled(withSchema, long)),
  );
});

void test('tools that the question turns off never make it too long for its model', async () => {
  const { offer } = offered(CONTROL_METERING_MODES.RECOUNTED);
  const small = {
    ...quote,
    offer: { ...offer, model: { ...offer.model, contextTokens: 4096 } },
  };
  const { inputTokens } = await recountSessionInput(
    small,
    { ...asTool, toolChoice: TOOL_CHOICES.NONE },
    { ...tokenizer, chat: (messages) => messages.length },
  );
  assert.equal(inputTokens, 1);
});

void test('a schema never makes a recounted question too long for its model', async () => {
  const { offer } = offered(CONTROL_METERING_MODES.RECOUNTED);
  const small = {
    ...quote,
    offer: { ...offer, model: { ...offer.model, contextTokens: 4096 } },
  };
  const { inputTokens } = await recountSessionInput(
    small,
    withSchema,
    tokenizer,
  );
  assert.equal(inputTokens, words('Synthetic question'));
});
