import assert from 'node:assert/strict';
import { test } from 'node:test';

import { estimatedInputTokens, fittedAnswer } from '@gyblos/buyer/input-size';
import { questionBoundFor } from '@gyblos/buyer/session-requirements';
import {
  CONTROL_METERING_MODES,
  FREE_CHAT_ROLES,
  type ControlMeteringMode,
} from '@gyblos/protocol/constants';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';

const schema = JSON.stringify({ description: 'x'.repeat(20_000) });
const asked: FreeExecutionBuildInput = {
  messages: [{ role: FREE_CHAT_ROLES.USER, content: 'Synthetic question' }],
  maxTokens: 4096,
};
const withSchema: FreeExecutionBuildInput = {
  ...asked,
  options: { response_format: { type: 'json_schema', name: 'form', schema } },
};
const asTool: FreeExecutionBuildInput = {
  ...asked,
  tools: [{ name: 'form', parameters: schema }],
};
const fitted = (
  input: FreeExecutionBuildInput,
  meteringMode: ControlMeteringMode,
) =>
  fittedAnswer(input, {
    maxTokens: 4096,
    meteringMode,
    model: { name: 'synthetic', contextTokens: 22_000 },
  });
const noMeter = async () => assert.fail('a declared model has no tokenizer');

void test('the buyer counts a schema as one more tool for quotes, room and money on a declared offer', async () => {
  assert.equal(estimatedInputTokens(withSchema), estimatedInputTokens(asTool));
  assert.notEqual(
    estimatedInputTokens(withSchema),
    estimatedInputTokens(asked),
  );
  const { DECLARED, RECOUNTED } = CONTROL_METERING_MODES;
  assert.equal(fitted(withSchema, DECLARED), fitted(asTool, DECLARED));
  assert.notEqual(fitted(withSchema, DECLARED), fitted(asked, DECLARED));
  assert.equal(fitted(withSchema, RECOUNTED), fitted(asked, RECOUNTED));
  const bound = (input: FreeExecutionBuildInput) =>
    questionBoundFor(noMeter)(input, 'synthetic/other').inputTokens();
  assert.equal(await bound(withSchema), await bound(asTool));
  assert.notEqual(await bound(withSchema), await bound(asked));
});
