import assert from 'node:assert/strict';
import { test } from 'node:test';

import { questionBoundFor } from '@gyblos/buyer/session-requirements';
import { DECLARED_ESTIMATE } from '@gyblos/core/constants';
import { recountSessionInput } from '@gyblos/core/session-input';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import {
  CONTROL_METERING_MODES,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';
import {
  conversationBytes,
  type ToolChatMessage,
} from '@gyblos/protocol/tools';

import { batchStreamFixture } from './support/batch-stream-fixture';
import { SAMPLES } from './support/token-samples';

const MODEL = 'some-provider-model';
const bound = questionBoundFor(() => Promise.reject(new Error()));
const user = (content: string): ToolChatMessage => ({
  role: FREE_CHAT_ROLES.USER,
  content,
});
const reserved = (messages: ToolChatMessage[]) =>
  bound({ messages, maxTokens: 1 }, MODEL).inputTokens();
const bytes = (messages: ToolChatMessage[]) => DECLARED_METER.chat(messages);

void test('a question sets aside at least the tokens its text really holds', async () => {
  for (const [name, { text, tokens }] of Object.entries(SAMPLES)) {
    const amount = await reserved([user(text)]);
    assert.ok(amount >= tokens, `${name}: ${amount} for ${tokens}`);
    assert.ok(amount <= bytes([user(text)]), name);
  }
});

void test('code and prose set aside well under one token per byte', async () => {
  for (const name of ['code', 'numbered', 'english', 'spanish'] as const) {
    const messages = [user(SAMPLES[name].text)];
    assert.ok((await reserved(messages)) < bytes(messages) * 0.6, name);
  }
});

void test('a question never sets aside less than its seller checks for', async () => {
  const f = await batchStreamFixture(undefined, {
    maxTokens: 32,
    contextTokens: 262_144,
  });
  const { quote } = f.request.params;
  const offer = {
    ...quote.offer,
    meteringMode: CONTROL_METERING_MODES.DECLARED,
    maxAtomic: '1000000000',
  };
  for (const text of ['z'.repeat(100_000), 'a b c '.repeat(9000), ' \n']) {
    const { inputTokens } = recountSessionInput(
      { ...quote, offer },
      { messages: [user(text)], maxTokens: 1 },
      { chat: () => 0 },
    );
    const amount = await reserved([user(text)]);
    assert.ok(amount >= inputTokens, `${amount} for ${inputTokens}`);
  }
});

void test('tools and calls count in what a question sets aside', async () => {
  const text = SAMPLES.code.text;
  const plain = await reserved([user('hi')]);
  const calling: ToolChatMessage[] = [
    user('hi'),
    {
      role: FREE_CHAT_ROLES.ASSISTANT,
      content: '',
      toolCalls: [
        { id: 'a', name: 'write', arguments: JSON.stringify({ text }) },
      ],
    },
    { role: 'tool', toolCallId: 'a', content: text },
  ];
  assert.ok((await reserved(calling)) - plain >= SAMPLES.code.tokens * 2);
  const tools = [{ name: 'write', parameters: JSON.stringify({ text }) }];
  const offered = await bound(
    { messages: [user('hi')], tools, maxTokens: 1 },
    MODEL,
  ).inputTokens();
  assert.ok(offered - plain >= SAMPLES.code.tokens);
  assert.ok(
    offered >=
      conversationBytes({ messages: [user('hi')], tools }) /
        DECLARED_ESTIMATE.bytesPerToken,
  );
});
