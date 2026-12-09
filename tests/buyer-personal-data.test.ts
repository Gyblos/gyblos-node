import assert from 'node:assert/strict';
import test from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { ENGINE_DONE_REASONS, FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import type {
  FreeExecutionBuildInput,
  FreeExecutionResult,
} from '@gyblos/protocol/free-execution';
import { TOOL_CALLS_DONE } from '@gyblos/protocol/tools';

const SELECTION = { modelId: 'synthetic', variant: null, quantization: null };
const USAGE = { inputTokens: 4, outputTokens: 2 };
const MACOS = {
  home: '/Users/canary',
  user: 'canary',
  host: 'canary-mac.local',
};
const LINUX = { home: '/home/canary', user: 'canary', host: 'canary-linux' };
const WINDOWS = {
  home: 'C:\\Users\\canary',
  user: 'canary',
  host: 'CANARY-PC',
};
const CANARY = /canary/iu;

function answer(text: string): FreeExecutionResult {
  return { text, usage: USAGE, finishReason: ENGINE_DONE_REASONS.STOP };
}

void test('the seller receives no personal folder, user or host', async () => {
  const seen: FreeExecutionBuildInput[] = [];
  const server = await startFreeBuyerHttp(
    async (input) => {
      seen.push(input);
      return answer('run /home/user/project on user-host now');
    },
    { selection: SELECTION, maxTokens: 100, tools: true },
    { port: 0, identity: MACOS },
  );
  try {
    const response = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: SELECTION.modelId,
        messages: [
          {
            role: FREE_CHAT_ROLES.SYSTEM,
            content: `cwd ${MACOS.home}/project, host ${MACOS.host}`,
          },
          {
            role: FREE_CHAT_ROLES.USER,
            content: `Read ${MACOS.home}/project/notes.txt and /var/tmp/${MACOS.user}`,
          },
        ],
      }),
    });
    assert.equal(response.status, 200);
    const value = await response.json();
    assert.ok(
      !CANARY.test(JSON.stringify(seen)),
      `seller saw ${JSON.stringify(seen)}`,
    );
    assert.equal(
      seen[0]?.messages[0]?.content,
      'cwd /home/user/project, host user-host',
    );
    assert.equal(
      seen[0]?.messages[1]?.content,
      'Read /home/user/project/notes.txt and /var/tmp/user',
    );
    assert.equal(
      value.choices[0].message.content,
      `run ${MACOS.home}/project on ${MACOS.host} now`,
    );
  } finally {
    await server.close();
  }
});

void test('previous tool call arguments leave without the personal folder', async () => {
  const seen: FreeExecutionBuildInput[] = [];
  const server = await startFreeBuyerHttp(
    async (input) => {
      seen.push(input);
      return {
        text: '',
        usage: USAGE,
        finishReason: TOOL_CALLS_DONE,
        toolCalls: [
          {
            id: 'call_2',
            name: 'shell',
            arguments: '{"command":["ls","C:\\\\Users\\\\user\\\\src"]}',
          },
        ],
      };
    },
    { selection: SELECTION, maxTokens: 100, tools: true },
    { port: 0, identity: WINDOWS },
  );
  try {
    const response = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: SELECTION.modelId,
        tools: [
          {
            type: 'function',
            function: {
              name: 'shell',
              parameters: { type: 'object', properties: {} },
            },
          },
        ],
        messages: [
          {
            role: FREE_CHAT_ROLES.USER,
            content: `List ${WINDOWS.home}\\src`,
          },
          {
            role: FREE_CHAT_ROLES.ASSISTANT,
            content: null,
            tool_calls: [
              {
                id: 'call_1',
                type: 'function',
                function: {
                  name: 'shell',
                  arguments: '{"command":["ls","C:\\\\Users\\\\canary\\\\src"]}',
                },
              },
            ],
          },
          { role: 'tool', tool_call_id: 'call_1', content: 'a.txt' },
        ],
      }),
    });
    assert.equal(response.status, 200);
    const value = await response.json();
    assert.ok(
      !CANARY.test(JSON.stringify(seen)),
      `seller saw ${JSON.stringify(seen)}`,
    );
    const call = seen[0]?.messages[1];
    assert.equal(
      call && 'toolCalls' in call ? call.toolCalls?.[0]?.arguments : undefined,
      '{"command":["ls","C:\\\\Users\\\\user\\\\src"]}',
    );
    assert.equal(
      value.choices[0].message.tool_calls[0].function.arguments,
      '{"command":["ls","C:\\\\Users\\\\canary\\\\src"]}',
    );
  } finally {
    await server.close();
  }
});

void test('a placeholder split between two streamed fragments is restored once', async () => {
  const seen: FreeExecutionBuildInput[] = [];
  const server = await startFreeBuyerHttp(
    async () => answer(''),
    { selection: SELECTION, maxTokens: 100 },
    {
      port: 0,
      identity: LINUX,
      stream: async (input, _signal, onDelta) => {
        seen.push(input);
        await onDelta('run /home/us');
        await onDelta('er/project');
        await onDelta(' now');
        return answer('run /home/user/project now');
      },
    },
  );
  try {
    const response = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: SELECTION.modelId,
        stream: true,
        messages: [
          { role: FREE_CHAT_ROLES.USER, content: `Run ${LINUX.home}/project` },
        ],
      }),
    });
    assert.equal(response.status, 200);
    const body = await response.text();
    const fragments = body
      .split('\n\n')
      .filter((block) => block.includes('"delta"'))
      .map((block) => {
        const data = block.split('\n').find((line) => line.startsWith('data: '));
        const value = JSON.parse(data?.slice('data: '.length) ?? 'null');
        return value?.choices[0]?.delta?.content ?? '';
      });
    assert.equal(fragments.join(''), `run ${LINUX.home}/project now`);
    assert.ok(!body.includes('/home/user'), 'client saw a placeholder');
    assert.ok(!CANARY.test(JSON.stringify(seen)), 'seller saw the canary');
  } finally {
    await server.close();
  }
});
