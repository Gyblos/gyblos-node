import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as retiring from '@gyblos/buyer/session-retirement';
import { FREE_METERING, OVERBILLED_KINDS } from '@gyblos/node/constants';
import {
  boundDeclaredUsage,
  overbilledKind,
  verifyDeclaredUsage,
} from '@gyblos/node/declared-usage';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';

import { CHAT_COUNTS } from './support/conversation-counts';
import { CHATS, type Conversation } from './support/conversation-samples';

const TEMPLATE_WITH_MORE_TEXT = 1_600;
const CODE =
  'const total = items.reduce((sum, item) => sum + item.price, 0);\n';
const FACTOR = 100;

const asked = ({ messages }: Pick<Conversation, 'messages'>) => ({
  messages,
  maxTokens: 64,
});
const answered = (inputTokens: number) => ({
  text: 'ok',
  finishReason: ENGINE_DONE_REASONS.STOP,
  usage: { inputTokens, outputTokens: 1 },
});
const kindOf = (
  chat: Pick<Conversation, 'messages'> | undefined,
  inputTokens: number,
) => {
  assert.ok(chat);
  const result = answered(
    Math.min(inputTokens, DECLARED_METER.chat(chat.messages)),
  );
  const input = asked(chat);
  return overbilledKind(input, verifyDeclaredUsage(input, result), result);
};
const limitOf = (chat: Pick<Conversation, 'messages'>) => {
  const usage = boundDeclaredUsage(
    asked(chat),
    answered(Number.MAX_SAFE_INTEGER),
  );
  assert.ok(usage);
  return usage.inputTokens;
};

for (const [name, chat] of Object.entries(CHATS))
  for (const [template, counts] of Object.entries(
    CHAT_COUNTS[name as keyof typeof CHATS],
  ))
    void test(`no question of a growing chat is marked: ${name}, ${template}`, () => {
      assert.equal(counts.length, chat.length);
      for (const [question, count] of counts.entries())
        assert.equal(kindOf(chat[question], count), undefined, `${count}`);
    });

void test('a chat that repeats the same small excess in each question never stops the seller', () => {
  const state: retiring.RetirementState = {};
  const { onOverbilled } = retiring.overbilledPort(state);
  let marks = 0;
  for (const [question, count] of CHAT_COUNTS.englishChat.fixedText.entries()) {
    const kind = kindOf(
      CHATS.englishChat[question],
      count + TEMPLATE_WITH_MORE_TEXT,
    );
    if (!kind) continue;
    marks += 1;
    onOverbilled('A', kind);
  }
  assert.ok(marks > 2, `${marks} marks`);
  assert.deepEqual(retiring.stoppedSellers(state), []);
});

void test('an excess in the input is small up to 2,048 tokens or an eighth of the limit, whichever is larger', () => {
  for (const [length, small] of [
    [1, () => 2_048],
    [FACTOR, (limit: number) => Math.floor(limit / 8)],
  ] as const) {
    const chat = {
      messages: [
        { role: 'user' as const, content: CODE.repeat(length * FACTOR) },
      ],
    };
    const limit = limitOf(chat);
    const excess = small(limit);
    assert.equal(kindOf(chat, limit), undefined);
    assert.equal(kindOf(chat, limit + 1), OVERBILLED_KINDS.SLIGHT);
    assert.equal(kindOf(chat, limit + excess), OVERBILLED_KINDS.SLIGHT);
    assert.equal(kindOf(chat, limit + excess + 1), OVERBILLED_KINDS.INFLATED);
  }
});

void test('an inflated output counts even when the excess in the input is small', () => {
  const [chat] = CHATS.englishChat;
  assert.ok(chat);
  const result = {
    ...answered(1),
    usage: {
      inputTokens: limitOf(chat) + 1,
      outputTokens: 'ok'.length + FREE_METERING.declaredTemplateTokens,
    },
  };
  assert.equal(
    overbilledKind(asked(chat), result.usage, result),
    OVERBILLED_KINDS.INFLATED,
  );
});
