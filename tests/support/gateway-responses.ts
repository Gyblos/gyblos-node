import assert from 'node:assert/strict';

import { parseJson, record } from '@gyblos/gateway/contract';
import { responsesStream } from '@gyblos/gateway/responses';

export const model = 'managed/local';
export const shell = {
  type: 'function',
  name: 'shell',
  description: 'Run',
  strict: false,
  parameters: { type: 'object', properties: {} },
};
export const input = { model, input: 'hello', tools: [shell] };
export const counts = {
  prompt_tokens: 10,
  completion_tokens: 3,
  prompt_tokens_details: { cached_tokens: 8 },
  completion_tokens_details: { reasoning_tokens: 1 },
};
export const expectedUsage = {
  input_tokens: 10,
  input_tokens_details: { cached_tokens: 8 },
  output_tokens: 3,
  output_tokens_details: { reasoning_tokens: 1 },
  total_tokens: 13,
};
export function object(value: unknown) {
  assert.ok(record(value));
  return value;
}
export const data = (frame: unknown) =>
  'data: ' + JSON.stringify(frame) + '\r\n\r\n';
export const delta = (value: unknown, reason: string | null = null) =>
  data({ choices: [{ delta: value, finish_reason: reason }] });
export const done = 'data: [DONE]\n\n';
export function events(payload: string, split = false) {
  const stream = responsesStream(input);
  const bytes = new TextEncoder().encode(payload);
  const parts = split ? Array.from(bytes, (n) => Uint8Array.of(n)) : [bytes];
  const output = [
    ...parts.map((part) => stream.transform(part)),
    stream.flush(),
  ]
    .map((chunk) => new TextDecoder().decode(chunk))
    .join('');
  assert.equal(stream.done, true);
  assert.equal(stream.flush(), undefined);
  assert.equal(stream.transform(bytes), undefined);
  return output
    .split('\n\n')
    .filter(Boolean)
    .map((block, index) => {
      const [line, body] = block.split('\n');
      assert.ok(body && body.startsWith('data: '));
      const row = object(parseJson(body.slice('data: '.length)));
      assert.equal(line, 'event: ' + String(row.type));
      assert.equal(row.sequence_number, index);
      return row;
    });
}
