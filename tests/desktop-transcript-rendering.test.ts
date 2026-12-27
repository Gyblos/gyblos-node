import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { MESSAGE_STATE, type ChatMessage } from '@gyblos/desktop/chat-state';
import { groupTurns } from '@gyblos/desktop/chat-transcript';
import { PAYMENT_METHOD } from '@gyblos/desktop/constants';
import { CHAT_ROLE } from '@gyblos/desktop/ui-constants';

function message(
  id: string,
  role: ChatMessage['role'],
  text: string,
): ChatMessage {
  return {
    id,
    role,
    text,
    model: { id: 'measure-model', name: 'Measure model', free: true },
    state: MESSAGE_STATE.COMPLETE,
    tools: [],
    paymentMethod: PAYMENT_METHOD.USDC,
    sentAt: null,
  };
}

void test('turn grouping preserves message order and the existing user and assistant pairing rules', () => {
  const turns = groupTurns([
    message('u1', CHAT_ROLE.USER, 'first question'),
    message('a1', CHAT_ROLE.ASSISTANT, 'first answer'),
    message('a2', CHAT_ROLE.ASSISTANT, 'orphan answer'),
    message('u2', CHAT_ROLE.USER, 'second question'),
    message('a3', CHAT_ROLE.ASSISTANT, 'second answer'),
    message('u3', CHAT_ROLE.USER, 'unanswered question'),
    message('u4', CHAT_ROLE.USER, 'next question'),
  ]);
  assert.deepEqual(
    turns.map((turn) => [turn.id, turn.user?.id, turn.answer?.id]),
    [
      ['u1', 'u1', 'a1'],
      ['a2', undefined, 'a2'],
      ['u2', 'u2', 'a3'],
      ['u3', 'u3', undefined],
      ['u4', 'u4', undefined],
    ],
  );
});

void test('transcript turns use browser-native offscreen rendering skips while keeping content available', async () => {
  const css = await readFile('apps/desktop/src/ui/chat.css', 'utf8');
  const block = css.match(/\.chat-turn\s*\{(?<body>[^}]*)\}/)?.groups?.body;
  assert.ok(block);
  assert.match(block, /content-visibility:\s*auto/);
  assert.match(block, /contain-intrinsic-size:\s*auto\s+[^;]+/);
});
