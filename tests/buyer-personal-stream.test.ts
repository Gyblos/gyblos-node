import assert from 'node:assert/strict';
import test from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import {
  personalMask,
  type PersonalIdentity,
} from '@gyblos/buyer/personal-data';
import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';
import type { FreeExecutionResult } from '@gyblos/protocol/free-execution';

const SELECTION = { modelId: 'synthetic', variant: null, quantization: null };
const USAGE = { inputTokens: 4, outputTokens: 2 };
const LINUX: PersonalIdentity = {
  home: '/home/canary',
  user: 'canary',
  host: 'canary-linux',
};
const MACOS: PersonalIdentity = {
  home: '/Users/canary',
  user: 'canary',
  host: 'canary-mac.local',
};
const WINDOWS: PersonalIdentity = {
  home: 'C:\\Users\\canary',
  user: 'canary',
  host: 'CANARY-PC',
};

function answer(text: string): FreeExecutionResult {
  return { text, usage: USAGE, finishReason: ENGINE_DONE_REASONS.STOP };
}

function post(url: string, body: unknown) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function fragments(body: string): string[] {
  return body
    .split('\n\n')
    .filter((block) => block.includes('"delta"'))
    .map((block) => {
      const data = block.split('\n').find((line) => line.startsWith('data: '));
      const value = JSON.parse(data?.slice('data: '.length) ?? 'null');
      return value?.choices[0]?.delta?.content ?? '';
    });
}

async function streamed(body: unknown, identity: PersonalIdentity) {
  const server = await startFreeBuyerHttp(
    async () => answer(''),
    { selection: SELECTION, maxTokens: 100 },
    {
      port: 0,
      identity,
      stream: async (_input, _signal, onDelta) => {
        const parts = Array.isArray(body) ? body : [];
        for (const part of parts) await onDelta(String(part));
        return answer(parts.join(''));
      },
    },
  );
  try {
    const response = await post(server.url, {
      model: SELECTION.modelId,
      stream: true,
      messages: [{ role: FREE_CHAT_ROLES.USER, content: 'Run it' }],
    });
    assert.equal(response.status, 200);
    return fragments(await response.text()).join('');
  } finally {
    await server.close();
  }
}

void test('a placeholder split between two streamed fragments is restored once', async () => {
  assert.equal(
    await streamed(['run /home/us', 'er/project', ' now'], LINUX),
    `run ${LINUX.home}/project now`,
  );
});

void test('a fragment that ends a placeholder is never split from its start', async () => {
  assert.equal(
    await streamed(['run /home', '/user', '/project'], LINUX),
    `run ${LINUX.home}/project`,
  );
});

function streamedText(
  mask: ReturnType<typeof personalMask>,
  text: string,
  cuts: readonly number[],
) {
  const stream = mask.stream();
  let shown = '';
  let at = 0;
  for (const cut of [...cuts, text.length]) {
    shown += stream.next(text.slice(at, cut));
    at = cut;
  }
  return shown + stream.flush();
}

void test('every split of an answer restores the whole path', () => {
  const samples = [
    { identity: LINUX, text: 'run /home/user/project now' },
    {
      identity: MACOS,
      text: 'the file is /home/user/notes.txt and /var/tmp/user',
    },
    {
      identity: WINDOWS,
      text: 'open C:\\Users\\user\\src and C:/Users/user/lib',
    },
    {
      identity: WINDOWS,
      text: '{"command":["ls","C:\\\\Users\\\\user\\\\src"]}',
    },
  ];
  for (const { identity, text } of samples) {
    const mask = personalMask(identity);
    const expected = mask.shown(text);
    for (let at = 1; at < text.length; at += 1)
      assert.equal(
        streamedText(mask, text, [at]),
        expected,
        `${text} at ${at}`,
      );
    for (let at = 1; at < text.length - 1; at += 1)
      assert.equal(
        streamedText(mask, text, [at, at + 1]),
        expected,
        `${text} at ${at}`,
      );
  }
});

void test('a placeholder that ends a fragment waits for the next character', () => {
  const stream = personalMask(LINUX).stream();
  assert.equal(stream.next('your home is /home/user'), 'your home is ');
  assert.equal(stream.next(' and more'), `${LINUX.home} and more`);
  assert.equal(stream.flush(), '');
  const ending = personalMask(LINUX).stream();
  assert.equal(ending.next('done: /home/user'), 'done: ');
  assert.equal(ending.flush(), LINUX.home);
});
