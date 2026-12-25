import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { FIELD_USES, REQUEST_FIELDS } from '@gyblos/buyer/chat-fields';
import type { ChatResult } from '@gyblos/buyer/free-sse';
import type { OptionInput } from '@gyblos/buyer/option-needs';
import { FREE_EXECUTION } from '@gyblos/protocol/constants';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';

import { operatorFetch } from './support/buyer-http-auth';
import {
  CALLS,
  CODEX,
  developer,
  events,
  host,
  MODEL,
  SHELL,
  TEXT,
  user,
} from './support/buyer-responses';
import { sendOversized } from './support/oversized-request';

const PATHS = {
  chat: '/v1/chat/completions',
  messages: '/v1/messages',
  responses: '/v1/responses',
} as const;
type Path = keyof typeof PATHS;
type Fields = Readonly<Record<string, unknown>>;

const TOOL = {
  name: SHELL.name,
  description: SHELL.description,
};
const ASK = [{ role: 'user', content: 'hi' }];
const BASE: Readonly<Record<Path, Fields>> = {
  chat: { model: MODEL, messages: ASK },
  messages: { model: MODEL, max_tokens: 64, messages: ASK },
  responses: { model: MODEL, input: 'hi' },
};
const TOOLS: Readonly<Record<Path, Fields>> = {
  chat: {
    tools: [
      { type: 'function', function: { ...TOOL, parameters: SHELL.parameters } },
    ],
  },
  messages: { tools: [{ ...TOOL, input_schema: SHELL.parameters }] },
  responses: { tools: [SHELL] },
};
const ONE_CALL: Readonly<Record<Path, Fields>> = {
  chat: { parallel_tool_calls: false },
  messages: { tool_choice: { type: 'auto', disable_parallel_tool_use: true } },
  responses: { parallel_tool_calls: false },
};
const EVERY_PATH = Object.keys(PATHS) as Path[];

async function endpoint(t: TestContext, result: ChatResult = TEXT) {
  const seen: FreeExecutionBuildInput[] = [];
  const server = await host(result, seen);
  t.after(server.close);
  const url = (path: Path) => server.url.replace(PATHS.chat, PATHS[path]);
  const sendText = (path: Path, body: string) =>
    operatorFetch(url(path), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
  const send = (path: Path, fields: Fields) =>
    sendText(path, JSON.stringify({ ...BASE[path], ...fields }));
  return { seen, send, sendText, url };
}

void test('Codex 0.180.0 compacts: no tools, automatic choice and one call at a time', async (t) => {
  const { seen, send } = await endpoint(t);
  const response = await send('responses', {
    ...CODEX,
    instructions: 'You are a coding agent.',
    input: [
      developer('Permissions'),
      user('Do the steps.'),
      {
        type: 'function_call',
        id: 'fc_1',
        status: 'completed',
        call_id: 'call_1',
        name: SHELL.name,
        arguments: '{"command":["ls"]}',
      },
      {
        type: 'function_call_output',
        id: 'fco_1',
        call_id: 'call_1',
        output: 'a.txt',
      },
      user('Write a summary of the conversation.'),
    ],
    tools: [],
    tool_choice: 'auto',
    parallel_tool_calls: false,
    include: ['reasoning.encrypted_content'],
    stream: true,
  });
  const body = await response.text();
  assert.equal(response.status, 200, body);
  assert.equal(events(body).at(-1).type, 'response.completed');
  assert.equal(seen[0]!.tools, undefined);
  assert.equal(seen[0]!.toolChoice, undefined);
  assert.equal(seen[0]!.messages.length, 5);
});

void test('an automatic tool choice without tools asks for nothing', async (t) => {
  const { seen, send } = await endpoint(t);
  for (const [path, fields] of [
    ['chat', { tools: [], tool_choice: 'auto' }],
    ['chat', { tool_choice: 'auto' }],
    ['messages', { tools: [], tool_choice: { type: 'auto' } }],
    ['responses', { tools: [], tool_choice: 'auto' }],
    ['responses', { tools: [{ type: 'web_search' }], tool_choice: 'auto' }],
  ] as const) {
    const response = await send(path, fields);
    assert.equal(response.status, 200, `${path} ${await response.text()}`);
    assert.equal(seen.at(-1)!.toolChoice, undefined);
  }
  for (const [path, tool_choice] of [
    ['chat', 'required'],
    ['messages', { type: 'any' }],
    ['responses', 'required'],
  ] as const) {
    const response = await send(path, { tool_choice });
    assert.equal(response.status, 400, path);
    assert.equal((await response.json()).error.param, 'tool_choice');
  }
});

void test('fields that do not change the answer are accepted and never reach a seller', async (t) => {
  const { seen, send } = await endpoint(t);
  const caching = {
    prompt_cache_key: 'thread',
    prompt_cache_options: { mode: 'implicit' },
    prompt_cache_retention: '24h',
    safety_identifier: 'synthetic',
  };
  for (const [path, fields] of [
    ['chat', caching],
    ['chat', { modalities: ['text'] }],
    ['chat', { cache_control: { type: 'ephemeral' } }],
    ['messages', { cache_control: { type: 'ephemeral' } }],
    ['responses', caching],
  ] as const) {
    const plain = await send(path, {});
    assert.equal(plain.status, 200, path);
    const response = await send(path, fields);
    assert.equal(response.status, 200, `${path} ${await response.text()}`);
    assert.deepEqual(seen.at(-1), seen.at(-2), JSON.stringify(fields));
  }
});

void test('a field that would change the answer is refused by its name, before any seller', async (t) => {
  const { seen, send } = await endpoint(t);
  const schema = { type: 'json_schema', schema: { type: 'object' } };
  for (const [path, fields, name] of [
    ['messages', { output_config: { format: schema } }, 'output_config.format'],
    [
      'messages',
      { output_config: { effort: 'high', task_budget: { total: 1 } } },
      'output_config.task_budget',
    ],
    ['messages', { output_config: 'high' }, 'output_config'],
    ['responses', { reasoning: { effort: 'x' } }, 'reasoning.effort'],
    ['messages', { output_format: schema }, 'output_format'],
    ['messages', { container: 'c_1' }, 'container'],
    ['chat', { response_format: schema }, 'response_format'],
    ['chat', { modalities: ['text', 'audio'] }, 'modalities'],
    ['chat', { audio: { voice: 'x' } }, 'audio'],
    ['responses', { text: { format: schema } }, 'text.format'],
    ['responses', { prompt: { id: 'p_1' } }, 'prompt'],
    ['chat', { frobnicate: 1 }, 'frobnicate'],
    ['messages', { frobnicate: 1 }, 'frobnicate'],
    ['responses', { frobnicate: 1 }, 'frobnicate'],
    ['responses', { parallel_tool_calls: 'false' }, 'parallel_tool_calls'],
  ] as const) {
    const response = await send(path, { ...TOOLS[path], ...fields });
    const { error } = await response.json();
    assert.equal(response.status, 400, `${path} ${name}`);
    assert.equal(error.param, name);
    assert.equal(
      error.message,
      `${name} is not supported yet; remove it or send its default`,
    );
  }
  assert.equal(seen.length, 0);
});

void test('every field of the table is answered as the table says, in the three formats', async (t) => {
  const { seen, send } = await endpoint(t);
  const nested = (name: string, value: unknown) =>
    name.split('.').reduceRight<unknown>(
      (inner, key) => ({
        [key]:
          key === 'tool_choice' && typeof inner === 'object'
            ? { type: 'auto', ...inner }
            : inner,
      }),
      value,
    ) as Fields;
  const refuses = async (path: Path, name: string, value: unknown) => {
    const count = seen.length;
    const response = await send(path, nested(name, value));
    assert.equal(response.status, 400, `${path} ${name}`);
    assert.equal((await response.json()).error.param, name);
    assert.equal(seen.length, count);
  };
  const unchanged = async (path: Path, name: string, value: unknown) => {
    await send(path, {});
    const response = await send(path, nested(name, value));
    assert.equal(response.status, 200, `${path} ${name}`);
    assert.deepEqual(seen.at(-1), seen.at(-2), `${path} ${name}`);
  };
  for (const [name, formats] of Object.entries(REQUEST_FIELDS))
    for (const path of EVERY_PATH) {
      const rule = formats[path];
      if (!rule) {
        if (!name.includes('.')) await refuses(path, name, { odd: true });
      } else if (rule.use === FIELD_USES.REFUSED) {
        await refuses(path, name, { odd: true });
        for (const accepted of rule.accepts ?? [])
          await unchanged(path, name, accepted);
      } else if (
        rule.use === FIELD_USES.PREFERRED ||
        rule.use === FIELD_USES.REQUIRED
      ) {
        await refuses(path, name, { odd: true });
        if (rule.neutral !== undefined)
          await unchanged(path, name, rule.neutral);
        const value = rule.neutral === 0 ? 1 : 0;
        const response = await send(path, nested(name, value));
        assert.equal(response.status, 200, `${path} ${name}`);
        const sent: OptionInput | undefined = seen.at(-1);
        assert.deepEqual(Object.keys(sent?.options ?? {}), [name]);
        assert.deepEqual(
          sent?.preferred,
          rule.use === FIELD_USES.PREFERRED ? [name] : undefined,
        );
      } else if (rule.use !== FIELD_USES.HONORED)
        await unchanged(path, name, { odd: true });
    }
});

void test('a conversation that only passes the limit with its tools is too long, so the tool compacts', async (t) => {
  const { seen, send } = await endpoint(t);
  const content = 'x'.repeat(FREE_EXECUTION.inputBytes - 64);
  const long: Readonly<Record<Path, Fields>> = {
    chat: { messages: [{ role: 'user', content }] },
    messages: { messages: [{ role: 'user', content }] },
    responses: { input: content },
  };
  for (const path of EVERY_PATH) {
    assert.equal((await send(path, long[path])).status, 200, path);
    const response = await send(path, { ...long[path], ...TOOLS[path] });
    const { error } = await response.json();
    assert.equal(response.status, 400, path);
    if (path === 'messages') assert.match(error.message, /^prompt is too long/);
    else assert.equal(error.code, 'context_length_exceeded');
  }
  assert.equal(seen.length, EVERY_PATH.length);
});

void test('a request body over the limit is a full conversation too, so the tool compacts', async (t) => {
  const { seen, url } = await endpoint(t);
  for (const path of EVERY_PATH)
    for (const declared of [true, false]) {
      const { status, error } = await sendOversized(url(path), declared);
      assert.equal(status, 400, path);
      if (path === 'messages') {
        assert.match(error.message, /^prompt is too long/);
        assert.equal(error.code, 'FREE_BUYER_REQUEST_TOO_LARGE');
      } else {
        assert.equal(error.code, 'context_length_exceeded');
        assert.equal(error.gyblos_code, 'FREE_BUYER_REQUEST_TOO_LARGE');
      }
      assert.equal(error.gyblos_never_sent, true);
    }
  assert.equal(seen.length, 0);
});

void test('Codex compacts a history whose oldest messages it had to drop', async (t) => {
  const { seen, send } = await endpoint(t);
  const call = {
    type: 'function_call',
    call_id: 'call_1',
    name: SHELL.name,
    arguments: '{"command":["ls"]}',
  };
  const output = {
    type: 'function_call_output',
    call_id: 'call_1',
    output: 'a.txt',
  };
  const answer = { type: 'message', role: 'assistant', content: 'Done.' };
  for (const start of [[call, output], [answer]]) {
    const response = await send('responses', {
      instructions: 'You are a coding agent.',
      input: [...start, user('Write a summary of the conversation.')],
    });
    assert.equal(response.status, 200, await response.text());
    assert.deepEqual(
      seen.at(-1)!.messages.map(({ role }) => role),
      start.length === 2
        ? ['system', 'user', 'assistant', 'tool', 'user']
        : ['system', 'user', 'assistant', 'user'],
    );
    assert.equal(seen.at(-1)!.messages[1]!.content, '[conversation continues]');
  }
  const orphan = await send('responses', { input: [output, user('hi')] });
  assert.equal(orphan.status, 400);
});

void test('a field inside another one is refused in a format that does not have it', async (t) => {
  const { seen, send } = await endpoint(t);
  for (const [path, param, fields] of [
    [
      'chat',
      'tool_choice.disable_parallel_tool_use',
      {
        ...TOOLS.chat,
        tool_choice: {
          type: 'function',
          function: { name: SHELL.name },
          disable_parallel_tool_use: true,
        },
      },
    ],
    [
      'responses',
      'tool_choice.disable_parallel_tool_use',
      {
        ...TOOLS.responses,
        tool_choice: {
          type: 'function',
          name: SHELL.name,
          disable_parallel_tool_use: true,
        },
      },
    ],
  ] as const) {
    const response = await send(path, fields);
    assert.equal(response.status, 400, `${path} ${param}`);
    assert.equal((await response.json()).error.param, param);
  }
  assert.equal(seen.length, 0);
});

void test('a key with a dot is not read as a field inside another one', async (t) => {
  const { seen, send } = await endpoint(t);
  for (const [path, key] of [
    ['chat', 'reasoning.effort'],
    ['messages', 'output_config.effort'],
    ['messages', 'tool_choice.disable_parallel_tool_use'],
    ['responses', 'text.verbosity'],
  ] as const) {
    const response = await send(path, { [key]: 'high' });
    assert.equal(response.status, 400, key);
  }
  assert.equal(seen.length, 0);
});

void test('a deeply nested value is refused by name, not answered as an internal error', async (t) => {
  const { sendText } = await endpoint(t);
  const levels = 60_000;
  const deep = '['.repeat(levels) + ']'.repeat(levels);
  for (const [path, field] of [
    ['chat', 'response_format'],
    ['chat', 'plugins'],
    ['messages', 'mcp_servers'],
    ['responses', 'temperature'],
  ] as const) {
    const body = JSON.stringify({ ...BASE[path], [field]: 'deep' });
    const response = await sendText(path, body.replace('"deep"', deep));
    const { error } = await response.json();
    assert.deepEqual([response.status, error.param], [400, field]);
  }
});

const [FIRST, SECOND] = CALLS.toolCalls!.map(({ id }) => id);

for (const path of ['chat', 'messages'] as const)
  void test(`${path}: asking for one call at a time is not applied, and every call arrives`, async (t) => {
    const { seen, send } = await endpoint(t, CALLS);
    for (const stream of [false, true]) {
      const response = await send(path, {
        ...TOOLS[path],
        ...ONE_CALL[path],
        stream,
      });
      const text = await response.text();
      assert.equal(response.status, 200, text);
      assert.ok(text.includes(FIRST!) && text.includes(SECOND!), text);
      assert.equal(JSON.stringify(seen.at(-1)).includes('parallel'), false);
    }
  });

void test('responses: one call at a time is refused with tools, and asks for nothing without them', async (t) => {
  const { seen, send } = await endpoint(t, CALLS);
  const refused = await send('responses', {
    ...TOOLS.responses,
    ...ONE_CALL.responses,
  });
  assert.equal(refused.status, 400);
  assert.equal((await refused.json()).error.param, 'parallel_tool_calls');
  assert.equal(seen.length, 0);
  for (const fields of [{}, { tools: [] }, { tools: [{ type: 'web_search' }] }])
    assert.equal(
      (await send('responses', { ...fields, ...ONE_CALL.responses })).status,
      200,
    );
});
