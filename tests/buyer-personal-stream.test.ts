import assert from 'node:assert/strict';
import test from 'node:test';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import {
  personalMask,
  type PersonalIdentity,
} from '@gyblos/buyer/personal-data';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';

import { OPERATOR_TOKEN } from './support/buyer-http-auth';
import {
  answer,
  fragments,
  LINUX,
  MACOS,
  post,
  SELECTION,
  WINDOWS,
} from './support/personal-fixtures';

async function streamed(body: unknown, identity: PersonalIdentity) {
  const server = await startFreeBuyerHttp(
    async () => answer(''),
    { selection: SELECTION, maxTokens: 100 },
    {
      port: 0,
      token: OPERATOR_TOKEN,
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

void test('a fragment holding only the end of a placeholder keeps the host', async () => {
  assert.equal(
    await streamed(['run /home', '/user', '/project', ' on user-host'], LINUX),
    `run ${LINUX.home}/project on ${LINUX.host}`,
  );
});

void test('a fragment cut inside a longer word restores nothing', async () => {
  assert.equal(
    await streamed(['see /', 'var/tmp/useruser-host now'], LINUX),
    'see /var/tmp/useruser-host now',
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
    { identity: LINUX, text: '/var/tmp/useruser-host' },
    { identity: LINUX, text: '/home/user-backup' },
    { identity: LINUX, text: 'copy /home/user to /home/user-old' },
    { identity: WINDOWS, text: 'C:\\Users\\user-old\\src' },
    { identity: WINDOWS, text: 'xC:\\Users\\useruser-host' },
    {
      identity: { home: '/Users/user', user: 'bob', host: 'bobs-mac' },
      text: 'a /Users/user/x and /home/user',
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
    for (let at = 1; at < text.length - 2; at += 1)
      assert.equal(
        streamedText(mask, text, [at, at + 1, at + 2]),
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
