import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  boundDeclaredUsage,
  declaredInflated,
  verifyDeclaredUsage,
} from '@gyblos/node/declared-usage';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';

import answers from './fixtures/dense-answers.json' with { type: 'json' };
import { CONVERSATION_COUNTS } from './support/conversation-counts';
import {
  AGENT_TOOLS,
  CONVERSATIONS,
  type Conversation,
} from './support/conversation-samples';

const MAX_TOKENS = 32_768;
const INFLATED = 2.5;
const AGENTS = ['readsCode', 'readsDense', 'writesDense', 'writesCode'];
const KINDS = Object.keys(CONVERSATIONS) as (keyof typeof CONVERSATIONS)[];

const asked = ({ messages, tools }: Conversation) => ({
  messages,
  ...(tools ? { tools } : {}),
  maxTokens: MAX_TOKENS,
});
const answered = (inputTokens: number) => ({
  text: 'ok',
  finishReason: ENGINE_DONE_REASONS.STOP,
  usage: { inputTokens, outputTokens: 1 },
});
const marked = (conversation: Conversation, inputTokens: number) => {
  const result = answered(inputTokens);
  const input = asked(conversation);
  return declaredInflated(input, verifyDeclaredUsage(input, result), result);
};
const billed = (conversation: Conversation, inputTokens: number) => {
  const input = asked(conversation);
  const usage = boundDeclaredUsage(input, answered(inputTokens));
  assert.ok(usage);
  return usage.inputTokens;
};
const ceiling = ({ messages, tools }: Conversation) =>
  DECLARED_METER.chat(messages, tools);

for (const kind of KINDS) {
  const conversation = CONVERSATIONS[kind];
  void test(`an honest input count is never marked: ${kind}, with every chat template measured`, () => {
    for (const count of CONVERSATION_COUNTS[kind])
      assert.equal(
        marked(conversation, Math.min(count, ceiling(conversation))),
        false,
        `${count} tokens`,
      );
  });

  void test(`the seller never bills an input that the buyer would mark: ${kind}`, () => {
    for (const reported of [
      ...CONVERSATION_COUNTS[kind],
      ceiling(conversation),
      10 * ceiling(conversation),
    ])
      assert.equal(marked(conversation, billed(conversation, reported)), false);
  });

  void test(`the seller bills an honest input count as it is: ${kind}`, () => {
    for (const count of CONVERSATION_COUNTS[kind])
      assert.equal(
        billed(conversation, count),
        Math.min(count, ceiling(conversation)),
      );
  });
}

for (const kind of KINDS.filter((name) => AGENTS.includes(name)))
  void test(`an input of two and a half times the highest count of an agent is marked: ${kind}`, () => {
    const conversation = CONVERSATIONS[kind];
    const inflated = Math.ceil(
      Math.max(...CONVERSATION_COUNTS[kind]) * INFLATED,
    );
    assert.equal(
      marked(conversation, Math.min(inflated, ceiling(conversation))),
      true,
    );
  });

for (const { kind, text, tokens } of answers)
  void test(`a long conversation with ${kind} never marks an honest input, with six tokenizers`, () => {
    const conversation = {
      messages: Array.from({ length: 21 }, (_, index) => ({
        role: index % 2 ? ('assistant' as const) : ('user' as const),
        content: text,
      })),
      tools: [...AGENT_TOOLS],
    };
    for (const count of Object.values(tokens))
      assert.equal(marked(conversation, 21 * (count + 7)), false);
  });
