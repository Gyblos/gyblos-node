import assert from 'node:assert/strict';
import { test } from 'node:test';

import { safeChat } from '@gyblos/gateway/contract';
import {
  messagesChat,
  messagesError,
  messagesReply,
} from '@gyblos/gateway/messages';
import { FREE_EXECUTION } from '@gyblos/protocol/constants';
import { TOOL_LIMITS } from '@gyblos/protocol/tools';

const text = (value: string) => ({ type: 'text', text: value });
const user = { role: 'user', content: 'start' };
const schema = { type: 'object', properties: { path: { type: 'string' } } };
const tool = { name: 'Read', input_schema: schema };
const args = { path: 'demo' };
const use = { type: 'tool_use', id: 'call_a', name: 'Read', input: args };
const assistant = { role: 'assistant', content: [use] };
const result = { type: 'tool_result', tool_use_id: use.id, content: 'ok' };
const fn = { type: 'function', function: { name: 'Read' } };
const call = {
  id: use.id,
  type: 'function',
  function: { name: 'Read', arguments: JSON.stringify(args) },
};
const request = {
  model: 'qwen3-0.6b',
  max_tokens: 32,
  messages: [user],
};
const usage = {
  prompt_tokens: 8,
  completion_tokens: 3,
  prompt_tokens_details: { cached_tokens: 5 },
};

void test('Messages translates a Claude Code round trip without forwarding identity or provider cache hints', () => {
  const input = {
    ...request,
    stream: true,
    system: [{ ...text('instructions'), cache_control: { type: 'ephemeral' } }],
    messages: [
      { role: 'system', content: 'extra' },
      user,
      {
        role: 'assistant',
        content: [{ type: 'thinking', thinking: 'private' }, text('read'), use],
      },
      {
        role: 'user',
        content: [
          { ...result, is_error: true, content: [text('lost')] },
          text('retry'),
        ],
      },
    ],
    metadata: { user_id: 'private' },
    cache_control: { type: 'ephemeral' },
    tools: [
      { ...tool, cache_control: { type: 'ephemeral' }, defer_loading: true },
    ],
    tool_choice: {
      type: 'tool',
      name: 'Read',
      disable_parallel_tool_use: true,
    },
    temperature: 0,
    top_p: 1,
    stop_sequences: ['end'],
  };
  assert.deepEqual(safeChat(messagesChat(input)), {
    ...request,
    stream: true,
    messages: [
      { role: 'system', content: 'instructions\n\nextra' },
      user,
      { role: 'assistant', content: 'read', tool_calls: [call] },
      { role: 'tool', tool_call_id: use.id, content: 'Error: lost' },
      { role: 'user', content: 'retry' },
    ],
    tools: [
      { type: 'function', function: { name: 'Read', parameters: schema } },
    ],
    tool_choice: fn,
    parallel_tool_calls: false,
    temperature: 0,
    top_p: 1,
    stop: ['end'],
  });
});

void test('Messages maps tool policy, reasoning and JSON output to supported Chat fields', () => {
  for (const [type, expected] of [
    ['any', 'required'],
    ['auto', 'auto'],
    ['none', 'none'],
  ]) {
    const chat = messagesChat({
      ...request,
      tools: [tool],
      tool_choice: { type },
      thinking: { type: 'adaptive' },
      output_config: { effort: 'max', format: { type: 'json_schema', schema } },
    });
    assert.equal(chat.tool_choice, expected);
    assert.equal(chat.reasoning_effort, 'high');
    assert.deepEqual(chat.response_format, {
      type: 'json_schema',
      json_schema: { name: 'response', schema },
    });
  }
  const chat = messagesChat({
    ...request,
    thinking: { type: 'enabled', budget_tokens: 1024 },
  });
  assert.equal(chat.reasoning_effort, 'low');
});

void test('Messages refuses unsupported parts, malformed history and invalid or oversized tool contracts before dispatch', () => {
  for (const extra of [
    { max_tokens: 0 },
    { max_tokens: undefined },
    { max_tokens: 4097 },
    { stream: 'true' },
    { system: [{ type: 'image' }] },
    { messages: [] },
    { messages: [assistant] },
    { messages: [{ role: 'user', content: [result] }] },
    {
      messages: [
        user,
        assistant,
        { role: 'user', content: [{ ...result, tool_use_id: 'other' }] },
      ],
    },
    {
      messages: [user, assistant, { role: 'user', content: [result, result] }],
    },
    { messages: [{ role: 'user', content: [{ type: 'document' }] }] },
    { messages: Array(FREE_EXECUTION.maxMessages + 1).fill(user) },
    { tools: [tool, tool] },
    { tools: [{ ...tool, type: 'web_search_20250305' }] },
    { tools: [{ ...tool, input_schema: [] }] },
    {
      tools: [
        { ...tool, input_schema: { a: 'x'.repeat(TOOL_LIMITS.jsonBytes) } },
      ],
    },
    { tools: [tool], tool_choice: { type: 'tool', name: 'Other' } },
    { tools: [], tool_choice: { type: 'any' } },
    { mcp_servers: [{}] },
    { stop_sequences: [''] },
    { stop_sequences: ['a', 'b', 'c', 'd', 'e'] },
    { temperature: 2 },
    { top_p: -1 },
    { unknown: true },
    { n: 2 },
  ])
    assert.throws(() => messagesChat({ ...request, ...extra }));
});

void test('Messages uses the requested model, exact allowed tool calls and disjoint usage without provider metadata', () => {
  const reply = messagesReply(
    {
      id: 'private',
      model: 'private',
      usage,
      choices: [
        {
          message: {
            role: 'assistant',
            content: 'ok',
            reasoning_content: 'think',
            tool_calls: [call],
          },
          finish_reason: 'tool_calls',
        },
      ],
    },
    { ...request, tools: [tool] },
  );
  assert.match(String(reply.id), /^msg_[a-f0-9]{32}$/);
  assert.deepEqual(reply, {
    type: 'message',
    id: reply.id,
    model: request.model,
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: 'think', signature: '' },
      text('ok'),
      use,
    ],
    usage: { input_tokens: 3, output_tokens: 3, cache_read_input_tokens: 5 },
    stop_reason: 'tool_use',
    stop_sequence: null,
  });
});

void test('Messages distinguishes absent cache, a measured miss and truncated output while respecting hidden thinking', () => {
  for (const cached of [undefined, 0]) {
    const reply = messagesReply(
      {
        choices: [
          {
            message: { content: 'ok', reasoning: 'private' },
            finish_reason: 'length',
          },
        ],
        usage: { ...usage, prompt_tokens_details: { cached_tokens: cached } },
      },
      { ...request, thinking: { type: 'adaptive', display: 'omitted' } },
    );
    assert.deepEqual(reply.content, [text('ok')]);
    assert.equal(reply.stop_reason, 'max_tokens');
    assert.deepEqual(reply.usage, {
      input_tokens: 8,
      output_tokens: 3,
      ...(cached === 0 && { cache_read_input_tokens: 0 }),
    });
  }
});

void test('Messages rejects malformed or unrequested calls instead of emitting actions to a client', () => {
  const reply = (tool_calls: unknown[], input: Record<string, unknown>) =>
    messagesReply(
      {
        usage,
        choices: [{ message: { tool_calls }, finish_reason: 'tool_calls' }],
      },
      input,
    );
  const input = { ...request, tools: [tool] };
  assert.throws(() => reply([call], request));
  assert.throws(() =>
    reply([call], { ...input, tool_choice: { type: 'none' } }),
  );
  assert.throws(() => reply([call, call], input));
  assert.throws(() =>
    reply([{ ...call, function: { name: 'Read', arguments: '[]' } }], input),
  );
  assert.throws(() =>
    reply([{ ...call, function: { name: 'Other', arguments: '{}' } }], input),
  );
  assert.throws(() =>
    reply([call, { ...call, id: 'call_b' }], {
      ...input,
      tool_choice: { type: 'auto', disable_parallel_tool_use: true },
    }),
  );
});

void test('Messages errors distinguish authorization, validation, capacity and upstream failures', () => {
  for (const [status, type] of Object.entries({
    400: 'invalid_request_error',
    401: 'authentication_error',
    403: 'permission_error',
    404: 'not_found_error',
    413: 'request_too_large',
    429: 'rate_limit_error',
    502: 'api_error',
    504: 'timeout_error',
  }))
    assert.deepEqual(messagesError(Number(status), 'request_failed'), {
      type: 'error',
      error: { type, message: 'request_failed' },
    });
});

void test('Messages follows the buyer byte limit for long Claude Code tool descriptions without splitting Unicode', () => {
  const prefix = 'x'.repeat(TOOL_LIMITS.descriptionBytes - 1);
  const chat = messagesChat({
    ...request,
    tools: [{ ...tool, description: prefix + '🦜' }],
  });
  assert.deepEqual(chat.tools, [
    {
      type: 'function',
      function: { name: 'Read', parameters: schema, description: prefix },
    },
  ]);
});

void test('Messages accepts only requested stop sequences and avoids exposing upstream metadata', () => {
  const response = {
    id: 'upstream_private',
    choices: [
      {
        message: { content: 'done' },
        finish_reason: 'stop',
        stop_sequence: 'END',
      },
    ],
  };
  const allowed = messagesReply(response, {
    ...request,
    stop_sequences: ['END'],
  });
  assert.equal(allowed.stop_reason, 'stop_sequence');
  assert.equal(allowed.stop_sequence, 'END');
  assert.doesNotMatch(JSON.stringify(allowed), /upstream_private/);
  assert.throws(() => messagesReply(response, request));
});

void test('Messages keeps adjacent user turns together after excluding prior thinking and empty text', () => {
  const chat = messagesChat({
    ...request,
    system: '',
    messages: [
      user,
      {
        role: 'assistant',
        content: [{ type: 'thinking', thinking: 'private' }],
      },
      { role: 'user', content: [text('continue')] },
    ],
  });
  assert.deepEqual(chat.messages, [
    { role: 'user', content: 'start\n\ncontinue' },
  ]);
  assert.throws(() =>
    messagesChat({
      ...request,
      messages: [{ role: 'user', content: '\ud800' }],
    }),
  );
});
