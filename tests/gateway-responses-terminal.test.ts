import assert from 'node:assert/strict';
import { test } from 'node:test';

import { responsesReply } from '@gyblos/gateway/responses';

import {
  counts,
  data,
  delta,
  done,
  events,
  expectedUsage,
  input,
  object,
} from './support/gateway-responses';

const call = {
  type: 'function',
  id: 'call_1',
  function: { name: 'shell', arguments: '{}' },
};

function refuses(payload: string) {
  const frames = events(payload);
  assert.equal(frames.at(-1)?.type, 'response.failed');
  assert.equal(
    frames.filter((frame) => frame.type === 'response.failed').length,
    1,
  );
  assert.doesNotMatch(
    JSON.stringify(frames),
    /function_call|output_item.done|response.completed|response.incomplete/,
  );
}

void test('Responses keeps only measured details from the same stream totals', () => {
  const end =
    delta({ content: 'hello' }, 'stop') + data({ choices: [], usage: counts });
  const totals = { prompt_tokens: 10, completion_tokens: 3 };
  const result = (usage: object) => {
    const frames = events(end + data({ choices: [], usage }) + done, true);
    return object(frames.at(-1)?.response).usage;
  };
  assert.deepEqual(result(totals), expectedUsage);
  assert.deepEqual(
    result({ ...totals, prompt_tokens_details: { cached_tokens: 0 } }),
    { ...expectedUsage, input_tokens_details: { cached_tokens: 0 } },
  );
  assert.deepEqual(
    result({ ...totals, completion_tokens_details: { reasoning_tokens: 0 } }),
    { ...expectedUsage, output_tokens_details: { reasoning_tokens: 0 } },
  );
  assert.deepEqual(result({ ...totals, completion_tokens: 4 }), {
    ...expectedUsage,
    output_tokens: 4,
    total_tokens: 14,
    input_tokens_details: { cached_tokens: 0 },
    output_tokens_details: { reasoning_tokens: 0 },
  });
});

void test('Responses validates every usage trailer before accepting later totals', () => {
  refuses(
    delta({ content: 'hello' }, 'stop') +
      data({
        choices: [],
        usage: { prompt_tokens: Number.MAX_SAFE_INTEGER, completion_tokens: 1 },
      }) +
      data({ choices: [], usage: counts }) +
      done,
  );
});

void test('Responses refuses partial text without a terminal choice even after usage and DONE', () => {
  const message = { content: 'partial' };
  const totals = data({ choices: [], usage: counts });
  refuses(delta(message) + totals + done);
  refuses(data({ choices: [{ delta: message }] }) + done);
  assert.throws(() => responsesReply({ choices: [{ message }] }, input));
  assert.throws(() =>
    responsesReply({ choices: [{ message, finish_reason: null }] }, input),
  );
});

for (const reason of ['stop', 'length', null, undefined]) {
  void test(
    'Responses never emits executable tools after ' +
      String(reason) +
      ' in a stream',
    () => {
      const value = { tool_calls: [{ ...call, index: 0 }] };
      refuses(
        data({ choices: [{ delta: value, finish_reason: reason }] }) + done,
      );
    },
  );
  void test(
    'Responses refuses a JSON tool call after ' + String(reason),
    () => {
      const message = { content: null, tool_calls: [call] };
      assert.throws(() =>
        responsesReply(
          { choices: [{ message, finish_reason: reason }] },
          input,
        ),
      );
    },
  );
}

void test('Responses refuses an unindexed fragment between parallel tool calls', () => {
  const start = delta({
    tool_calls: [
      { ...call, index: 0, function: { name: 'shell', arguments: '{"x":' } },
      {
        ...call,
        id: 'call_2',
        index: 1,
        function: { name: 'shell', arguments: '{"y":' },
      },
    ],
  });
  const fragment = delta({ tool_calls: [{ function: { arguments: '2}' } }] });
  const last = delta({
    tool_calls: [{ index: 1, function: { arguments: '1}' } }],
  });
  refuses(start + fragment + last + delta({}, 'tool_calls') + done);
});

void test('Responses refuses a tool finish without a complete tool', () => {
  refuses(delta({}, 'tool_calls') + done);
  assert.throws(() =>
    responsesReply(
      { choices: [{ message: {}, finish_reason: 'tool_calls' }] },
      input,
    ),
  );
});
