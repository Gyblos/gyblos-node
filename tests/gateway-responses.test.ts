import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  responsesChat,
  responsesReply,
  responsesStream,
} from '@gyblos/gateway/responses';

import {
  counts,
  data,
  delta,
  done,
  events,
  expectedUsage,
  input,
  model,
  object,
  shell,
} from './support/gateway-responses';

void test('Responses streams split UTF-8, text and cached usage through one terminal event', () => {
  const frames = events(
    ': ping\n' +
      delta({ content: '¡hola!' }) +
      delta({}, 'stop') +
      data({ choices: [], usage: counts }) +
      done +
      done,
    true,
  );
  assert.deepEqual(
    frames.map((e) => e.type),
    [
      'response.created',
      'response.output_item.added',
      'response.content_part.added',
      'response.output_text.delta',
      'response.output_text.done',
      'response.content_part.done',
      'response.output_item.done',
      'response.completed',
    ],
  );
  const terminal = object(frames.at(-1)?.response);
  assert.equal(terminal.id, object(frames[0]?.response).id);
  assert.deepEqual(terminal.usage, expectedUsage);
  assert.equal(frames[3]?.delta, '¡hola!');
  assert.deepEqual(terminal.output, [frames[6]?.item]);
});

void test('Responses converts malformed, interrupted, oversized and cut streams into one private failure', () => {
  for (const line of [
    'data: {bad-secret}\n\n',
    data({ error: { message: 'bad-secret' } }),
    delta({ content: 'partial' }),
    'data: ' + 'x'.repeat(1024 * 1024),
    delta({ tool_calls: [{ index: 55 }] }) + done,
    delta(
      {
        tool_calls: [
          {
            index: 0,
            id: 'call_1',
            function: { name: 'unknown', arguments: '{}' },
          },
        ],
      },
      'tool_calls',
    ) + done,
  ]) {
    const frames = events(line);
    assert.equal(frames.at(-1)?.type, 'response.failed');
    const reply = object(frames.at(-1)?.response);
    assert.equal(reply.status, 'failed');
    assert.equal(object(reply.error).code, 'invalid_prompt');
    assert.equal(JSON.stringify(frames).includes('bad-secret'), false);
    assert.equal(
      frames.filter((f) => f.type === 'response.completed').length,
      0,
    );
  }
});

void test('Responses translates Codex function calls and outputs in a stateless turn', () => {
  const chat = responsesChat({
    ...input,
    instructions: 'system',
    stream: true,
    store: false,
    max_output_tokens: 31,
    tools: [
      shell,
      { type: 'web_search' },
      { type: 'namespace', name: 'mcp__skip' },
    ],
    input: [
      {
        role: 'developer',
        content: [{ type: 'input_text', text: 'developer' }],
      },
      { role: 'user', content: 'first' },
      { type: 'reasoning', encrypted_content: 'omit' },
      {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'using tool' }],
      },
      {
        type: 'function_call',
        call_id: 'call_1',
        name: 'shell',
        arguments: '{}',
      },
      {
        type: 'function_call',
        call_id: 'call_2',
        name: 'shell',
        arguments: '{}',
      },
      {
        type: 'function_call_output',
        call_id: 'call_2',
        output: [{ type: 'input_text', text: 'two' }],
      },
      { type: 'function_call_output', call_id: 'call_1', output: 'one' },
    ],
    tool_choice: { type: 'function', name: 'shell' },
    parallel_tool_calls: true,
    reasoning: { effort: 'medium', summary: 'auto' },
    text: { verbosity: 'low' },
    prompt_cache_key: 'omit',
    client_metadata: { source: 'omit' },
    include: [],
  });
  const { type, ...definition } = shell;
  assert.deepEqual(chat, {
    model,
    max_tokens: 31,
    stream: true,
    stream_options: { include_usage: true },
    tools: [{ type, function: definition }],
    tool_choice: { type, function: { name: 'shell' } },
    parallel_tool_calls: true,
    reasoning_effort: 'medium',
    messages: [
      { role: 'system', content: 'system\n\ndeveloper' },
      { role: 'user', content: 'first' },
      {
        role: 'assistant',
        content: 'using tool',
        tool_calls: ['call_1', 'call_2'].map((id) => ({
          id,
          type,
          function: { name: 'shell', arguments: '{}' },
        })),
      },
      { role: 'tool', tool_call_id: 'call_2', content: 'two' },
      { role: 'tool', tool_call_id: 'call_1', content: 'one' },
    ],
  });
});

void test('Responses returns bounded JSON output without internal identifiers or payment fields', () => {
  const result = responsesReply(
    {
      id: 'private-id',
      model: 'private-model',
      payment: 'private',
      usage: counts,
      choices: [
        {
          message: { content: 'hi', reasoning_content: 'why' },
          finish_reason: 'length',
        },
      ],
    },
    input,
  );
  assert.equal(result.status, 'incomplete');
  assert.equal(result.model, model);
  assert.deepEqual(result.incomplete_details, { reason: 'max_output_tokens' });
  assert.deepEqual(result.usage, expectedUsage);
  assert.ok(Array.isArray(result.output));
  assert.deepEqual(object(result.output[0]).summary, [
    { type: 'summary_text', text: 'why' },
  ]);
  assert.deepEqual(object(result.output[1]).content, [
    { type: 'output_text', text: 'hi', annotations: [] },
  ]);
  assert.equal(JSON.stringify(result).includes('private'), false);
});

void test('Responses preserves requested schemas and ignores only stateless Codex hints', () => {
  const schema = { name: 'Answer', strict: true, schema: { type: 'object' } };
  const chat = responsesChat({
    model,
    input: 'hello',
    text: { format: { type: 'json_schema', ...schema } },
    stream: false,
    background: false,
    previous_response_id: null,
    top_p: 0.8,
    temperature: 0,
    include: ['reasoning.encrypted_content'],
  });
  assert.deepEqual(chat, {
    model,
    messages: [{ role: 'user', content: 'hello' }],
    stream: false,
    response_format: { type: 'json_schema', json_schema: schema },
    temperature: 0,
    top_p: 0.8,
  });
  const resumed = responsesChat({
    model,
    input: [
      { type: 'function_call', call_id: 'abc', name: 'shell', arguments: '{}' },
      {
        type: 'function_call_output',
        call_id: 'abc',
        output: [{ type: 'input_image', image_url: 'private' }],
      },
    ],
  });
  assert.equal(JSON.stringify(resumed).includes('private'), false);
  assert.ok(Array.isArray(resumed.messages));
  assert.equal(object(resumed.messages[0]).content, '[conversation continues]');
});

void test('Responses refuses invalid options, tool history and bounds before dispatch', () => {
  for (const patch of [
    { store: true },
    { background: true },
    { previous_response_id: 'r' },
    { conversation: 'c' },
    { input: [] },
    { input: [{ role: 'user', content: [{ type: 'input_audio' }] }] },
    {
      input: [{ type: 'function_call_output', call_id: 'orphan', output: '' }],
    },
    {
      input: [
        {
          type: 'function_call',
          call_id: 'pending',
          name: 'shell',
          arguments: '{}',
        },
      ],
    },
    { max_output_tokens: 4097 },
    { max_output_tokens: 0 },
    { temperature: 3 },
    { stream: 'true' },
    { parallel_tool_calls: 0 },
    { reasoning: { summary: 'detailed' } },
    { tools: [shell, shell] },
    { tools: [{ type: 'custom' }] },
    { tool_choice: { type: 'function', name: 'other' } },
    { unexpected: 'private' },
    { text: { format: { type: 'unsupported' } } },
  ])
    assert.throws(() => responsesChat({ ...input, ...patch }));
});

void test('Responses JSON tool calls are ready for a subsequent round trip and cannot invoke unoffered tools', () => {
  const call = {
    id: 'call_1',
    type: 'function',
    function: { name: 'shell', arguments: '{"first":1}' },
  };
  const completion = {
    choices: [
      {
        message: { content: null, tool_calls: [call] },
        finish_reason: 'tool_calls',
      },
    ],
  };
  const response = responsesReply(completion, input);
  assert.ok(Array.isArray(response.output));
  const item = object(response.output[0]);
  assert.ok(typeof item.id === 'string' && item.id.startsWith('fc_'));
  assert.deepEqual(response.output, [
    {
      type: 'function_call',
      status: 'completed',
      id: item.id,
      call_id: 'call_1',
      ...call.function,
    },
  ]);
  const next = responsesChat({
    ...input,
    input: [
      { role: 'user', content: 'hello' },
      item,
      { type: 'function_call_output', call_id: 'call_1', output: 'yes' },
    ],
  });
  assert.ok(Array.isArray(next.messages));
  assert.deepEqual(object(next.messages[1]).tool_calls, [call]);
  assert.throws(() =>
    responsesReply(completion, { ...input, tool_choice: 'none' }),
  );
  assert.throws(() => responsesReply({ choices: [] }, input));
});

void test('Responses SSE assembles interleaved call arguments, preserving call IDs and event indices', () => {
  const calls = (tool_calls: unknown[]) => delta({ tool_calls });
  const frames = events(
    calls([
      {
        index: 0,
        id: 'call_1',
        type: 'function',
        function: { name: 'shell', arguments: '{"x":' },
      },
      {
        index: 1,
        id: 'call_2',
        type: 'function',
        function: { name: 'shell', arguments: '{' },
      },
    ]) +
      calls([
        { index: 1, function: { arguments: '}' } },
        { index: 0, function: { arguments: '1}' } },
      ]) +
      delta({}, 'tool_calls') +
      data({ choices: [], usage: counts }) +
      done,
  );
  const output = object(frames.at(-1)?.response).output;
  assert.ok(Array.isArray(output));
  assert.equal(output.length, 2);
  for (const [i, args] of ['{"x":1}', '{}'].entries()) {
    const item = object(output[i]);
    assert.equal(item.type, 'function_call');
    assert.equal(item.call_id, 'call_' + (i + 1));
    assert.equal(item.arguments, args);
    const end = frames.find(
      (e) =>
        e.type === 'response.function_call_arguments.done' &&
        e.output_index === i,
    );
    assert.equal(end?.item_id, item.id);
    assert.equal(end?.arguments, args);
    assert.deepEqual(
      frames.find(
        (e) => e.type === 'response.output_item.done' && e.output_index === i,
      )?.item,
      item,
    );
  }
});

void test('Responses SSE keeps late reasoning separate and reports output exhaustion', () => {
  const frames = events(
    delta({ content: 'hello' }) +
      delta({ reasoning: 'why' }) +
      delta({}, 'length') +
      done,
  );
  assert.equal(frames.at(-1)?.type, 'response.incomplete');
  assert.equal(
    frames.find((e) => e.type === 'response.reasoning_summary_text.delta')
      ?.output_index,
    1,
  );
  const terminal = object(frames.at(-1)?.response);
  assert.deepEqual(terminal.incomplete_details, {
    reason: 'max_output_tokens',
  });
  assert.ok(Array.isArray(terminal.output));
  assert.equal(object(terminal.output[0]).type, 'message');
  assert.equal(object(terminal.output[1]).type, 'reasoning');
});

void test('Responses limits the emitted SSE bytes including repeated final output', () => {
  const stream = responsesStream(input);
  const bytes = stream.transform(
    new TextEncoder().encode(
      delta({ content: 'x'.repeat(900 * 1024) }) + delta({}, 'stop') + done,
    ),
  );
  assert.ok(bytes && bytes.byteLength <= 4 * 1024 * 1024);
  assert.equal(stream.done, true);
  assert.equal(stream.failed, true);
  const text = new TextDecoder().decode(bytes);
  assert.match(text, /event: response.failed/);
  assert.doesNotMatch(text, /event: response.completed/);
});
