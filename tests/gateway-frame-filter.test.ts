import assert from 'node:assert/strict';
import { test } from 'node:test';

import { StreamMeter } from '@gyblos/gateway/usage';

void test('frame redaction runs only after fragmented JSON is valid and never rewrites the measured usage', () => {
  const meter = new StreamMeter();
  const filter = (frame: Record<string, unknown>) => ({
    choices: frame.choices,
  });
  const partial =
    'data: {"choices":[],"secret":"canary","usage":{"prompt_tokens":4';
  assert.equal(meter.add(partial, filter), '');
  const text = meter.add(
    ',"completion_tokens":5}}\n\ndata: [DONE]\n\n',
    filter,
  );
  assert.equal(text, 'data: {"choices":[]}\n\ndata: [DONE]\n\n');
  assert.deepEqual(meter.tokens, { input: 4, output: 5 });
});
