import assert from 'node:assert/strict';
import { test } from 'node:test';

import { messagesStream } from '@gyblos/gateway/messages';
import { TOOL_LIMITS } from '@gyblos/protocol/tools';

const request = {
  model: 'qwen3-0.6b',
  max_tokens: 64,
  stream: true,
  messages: [{ role: 'user', content: 'hello' }],
  tools: [{ name: 'Read', input_schema: { type: 'object' } }],
};
const data = (value: unknown) => 'data: ' + JSON.stringify(value) + '\r\n\r\n';
const chunk = (delta: unknown, finish_reason: string | null = null) =>
  data({ choices: [{ index: 0, delta, finish_reason }] });
const done = 'data: [DONE]\n\n';
const usage = data({
  choices: [],
  usage: {
    prompt_tokens: 9,
    prompt_tokens_details: { cached_tokens: 4 },
    completion_tokens: 5,
  },
});
const end = chunk({}, 'stop');
const call = (index: number, id: string) => ({
  index,
  id,
  type: 'function',
  function: { name: 'Read', arguments: '{"x":' },
});
function input(
  text: string,
  chat: Record<string, unknown> = request,
  step = 1,
) {
  const decoder = new TextDecoder();
  const codec = messagesStream(chat);
  const bytes = new TextEncoder().encode(text);
  let output = '';
  for (let index = 0; index < bytes.length; index += step) {
    const next = codec.transform(bytes.subarray(index, index + step));
    if (next) output += decoder.decode(next, { stream: true });
    if (codec.done) break;
  }
  if (!codec.done) output += decoder.decode(codec.flush());
  const events = output
    .trim()
    .split('\n\n')
    .map((event) => {
      const [name, body] = event.split('\n');
      const row: unknown = JSON.parse(body!.slice('data: '.length));
      assert.ok(row && typeof row === 'object' && 'type' in row);
      assert.equal(name, 'event: ' + String(row.type));
      return row;
    });
  return { events, output, failed: codec.failed };
}
void test('Messages SSE streams unicode and thinking before a separate final usage frame', () => {
  const text =
    chunk({ role: 'assistant', reasoning: 'think' }) +
    chunk({ content: 'a🦜b' }) +
    end +
    usage +
    done;
  const { events, failed } = input(text);
  assert.equal(failed, false);
  assert.deepEqual(
    events.map((e) => e.type),
    [
      'message_start',
      'content_block_start',
      'content_block_delta',
      'content_block_stop',
      'content_block_start',
      'content_block_delta',
      'content_block_stop',
      'message_delta',
      'message_stop',
    ],
  );
  assert.deepEqual(events[2], {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'thinking_delta', thinking: 'think' },
  });
  assert.deepEqual(events[5], {
    type: 'content_block_delta',
    index: 1,
    delta: { type: 'text_delta', text: 'a🦜b' },
  });
  assert.deepEqual(events.at(-2), {
    type: 'message_delta',
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { input_tokens: 5, output_tokens: 5, cache_read_input_tokens: 4 },
  });
});
void test('Messages preserves measured reads only on a matching trailer with omitted details', () => {
  for (const [prompt_tokens, cached, expected] of [
    [9, undefined, 4],
    [9, 0, 0],
    [9, 10, undefined],
    [10, undefined, undefined],
  ] as const) {
    const trailer = data({
      choices: [],
      usage: {
        prompt_tokens,
        completion_tokens: 5,
        ...(cached !== undefined && {
          prompt_tokens_details: { cached_tokens: cached },
        }),
      },
    });
    const { events } = input(
      chunk({ content: 'hello' }) + end + usage + trailer + done,
    );
    assert.deepEqual(events.at(-2), {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: {
        input_tokens: prompt_tokens - (expected ?? 0),
        ...(expected !== undefined && { cache_read_input_tokens: expected }),
        output_tokens: 5,
      },
    });
  }
});
void test('Messages SSE sends a visible text delta before the provider finishes', () => {
  const stream = messagesStream(request);
  const output = stream.transform(
    new TextEncoder().encode(chunk({ content: 'hello' })),
  );
  assert.match(new TextDecoder().decode(output), /text_delta/);
  assert.equal(stream.done, false);
});
void test('Messages SSE combines split interleaved tool calls without emitting partial or unverified arguments', () => {
  const requestCalls = chunk({
    tool_calls: [call(0, 'call_0'), call(1, 'call_1')],
  });
  const args = chunk({
    tool_calls: [
      { index: 1, function: { arguments: '2}' } },
      { index: 0, function: { arguments: '1}' } },
    ],
  });
  const { events, failed } = input(
    requestCalls + args + chunk({}, 'tool_calls') + usage + done,
  );
  assert.equal(failed, false);
  assert.deepEqual(events[1], {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'tool_use', id: 'call_0', name: 'Read', input: {} },
  });
  assert.deepEqual(events[2], {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'input_json_delta', partial_json: '{"x":1}' },
  });
  assert.deepEqual(events[5], {
    type: 'content_block_delta',
    index: 1,
    delta: { type: 'input_json_delta', partial_json: '{"x":2}' },
  });
  assert.deepEqual(events.at(-2), {
    type: 'message_delta',
    delta: { stop_reason: 'tool_use', stop_sequence: null },
    usage: { input_tokens: 5, output_tokens: 5, cache_read_input_tokens: 4 },
  });
});
void test('Messages SSE returns one sanitized error on interruption, premature DONE, out-of-order data or invalid calls', () => {
  const malformed = chunk({ tool_calls: [call(0, 'private')] });
  for (const raw of [
    data({ error: { message: 'private' } }),
    chunk({ content: 'hi' }) + done,
    end + usage,
    'data: private\n\n',
    malformed + chunk({}, 'tool_calls') + usage + done,
    chunk({ tool_calls: [call(33, 'private')] }) + end + done,
    end + chunk({ content: 'private' }) + done,
    chunk({
      tool_calls: [
        { ...call(0, 'private'), function: { name: 'Other', arguments: '{}' } },
      ],
    }) +
      chunk({}, 'tool_calls') +
      done,
  ]) {
    const { events, output, failed } = input(raw, request, 256);
    assert.equal(failed, true);
    assert.equal(events.filter((e) => e.type === 'error').length, 1);
    assert.equal(events.at(-1)?.type, 'error');
    assert.doesNotMatch(output, /private|message_stop|input_json_delta/);
  }
});
void test('Messages SSE bounds accumulated tool arguments and never returns hidden thinking', () => {
  const raw =
    chunk({ reasoning_content: 'private' }) +
    chunk({ tool_calls: [call(0, 'a')] }) +
    chunk({
      tool_calls: [
        {
          index: 0,
          function: { arguments: 'x'.repeat(TOOL_LIMITS.jsonBytes) },
        },
      ],
    });
  const { failed, output } = input(
    raw,
    { ...request, thinking: { type: 'enabled', display: 'omitted' } },
    8192,
  );
  assert.equal(failed, true);
  assert.doesNotMatch(
    output,
    /private|thinking_delta|input_json_delta|message_stop/,
  );
});
