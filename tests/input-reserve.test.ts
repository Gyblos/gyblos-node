import assert from 'node:assert/strict';
import { test } from 'node:test';

import { questionBoundFor } from '@gyblos/buyer/session-requirements';
import { DECLARED_ESTIMATE } from '@gyblos/core/constants';
import { leastPaidInputTokens } from '@gyblos/core/input-reserve';
import { questionMaximumAtomic } from '@gyblos/core/pricing-v2';
import { recountSessionInput } from '@gyblos/core/session-input';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import {
  CONTROL_METERING_MODES,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { conversationBytes } from '@gyblos/protocol/request-options';
import type { ToolChatMessage } from '@gyblos/protocol/tools';

import { DECLARED_SELECTION } from './support/batch-declared-seller';
import { batchStreamFixture } from './support/batch-stream-fixture';
import { TOKEN_COUNTS } from './support/token-counts';
import { TOKEN_SAMPLES } from './support/token-samples';

const CODE_TOKENS = Math.max(...TOKEN_COUNTS.code.counts);
const MODEL = 'some-provider-model';
const bound = questionBoundFor(() => Promise.reject(new Error()));
const user = (content: string): ToolChatMessage => ({
  role: FREE_CHAT_ROLES.USER,
  content,
});
const reserved = (messages: ToolChatMessage[]) =>
  bound({ messages, maxTokens: 1 }, MODEL).inputTokens();
const bytes = (messages: ToolChatMessage[]) => DECLARED_METER.chat(messages);

const PRICES = {
  inputAtomicPerMtok: '290000',
  outputAtomicPerMtok: '1450000',
};
const ANSWER = 32;
async function declaredQuote(maxAtomic: string) {
  const { quote } = (
    await batchStreamFixture(undefined, {
      maxTokens: ANSWER,
      contextTokens: 262_144,
    })
  ).request.params;
  return {
    ...quote,
    offer: {
      ...quote.offer,
      meteringMode: CONTROL_METERING_MODES.DECLARED,
      selection: DECLARED_SELECTION,
      maxAtomic,
      prices: PRICES,
    },
  };
}
const accepted = async (text: string, inputTokens: number) =>
  recountSessionInput(
    await declaredQuote(
      questionMaximumAtomic(inputTokens, ANSWER, PRICES, '1000000'),
    ),
    { messages: [user(text)], maxTokens: ANSWER },
    { chat: () => 0 },
  );

const LONG = BATCH_CHANNEL.standardInputBytes + 1024;
const SHORT = 200 * 1024;
const FROM_A_QUARTER = ['code', 'english', 'spanish', 'chinese', 'russian'];
const samples = Object.entries(TOKEN_SAMPLES);
const atLeast = (text: string, size: number) =>
  text.repeat(Math.ceil(size / Buffer.byteLength(text)));

void test('a seller answers any text whose question set aside its estimate or its bytes', async () => {
  for (const [, text] of samples)
    for (const whole of [text, atLeast(text, SHORT), atLeast(text, LONG)]) {
      const messages = [user(whole)];
      await accepted(whole, await reserved(messages));
      await accepted(whole, bytes(messages));
    }
});

void test('a seller declines a long question whose signed maximum does not cover its text', async () => {
  for (const [name, text] of samples) {
    const whole = atLeast(text, LONG);
    const quarter = Math.ceil(bytes([user(whole)]) / 4);
    if ((await reserved([user(whole)])) > quarter * 1.1)
      await assert.rejects(
        accepted(whole, quarter),
        { code: PAID_EXECUTION_CODES.BUDGET_EXHAUSTED },
        name,
      );
  }
});

void test('a seller answers code and prose of up to 256 KiB for a quarter of its bytes', async () => {
  for (const [name, text] of samples)
    if (FROM_A_QUARTER.includes(name)) {
      const whole = atLeast(text, SHORT);
      await accepted(whole, Math.ceil(bytes([user(whole)]) / 4));
    }
});

void test('a seller declines a table of numbers whose signed maximum covers a quarter of its bytes', async () => {
  for (const name of ['numbers', 'csv', 'base64'] as const) {
    const whole = atLeast(TOKEN_SAMPLES[name], SHORT);
    const size = bytes([user(whole)]);
    await assert.rejects(accepted(whole, Math.ceil(size / 4)), {
      code: PAID_EXECUTION_CODES.BUDGET_EXHAUSTED,
    });
    await accepted(whole, Math.ceil(size / 2) + 16);
  }
});

void test('a question sets aside the tokens any sample really holds, within its bytes', async () => {
  for (const [name, { counts }] of Object.entries(TOKEN_COUNTS)) {
    const messages = [user(TOKEN_SAMPLES[name as keyof typeof TOKEN_SAMPLES])];
    const amount = await reserved(messages);
    const billable = Math.min(Math.max(...counts), bytes(messages));
    assert.ok(amount >= billable, `${name}: ${amount}`);
    assert.ok(amount <= bytes(messages), name);
  }
});

void test('a question never sets aside less than its seller checks for', async () => {
  const quote = await declaredQuote('1000000000');
  for (const text of ['z'.repeat(100_000), 'a b c '.repeat(9000), ' \n']) {
    const { inputTokens } = await recountSessionInput(
      quote,
      { messages: [user(text)], maxTokens: 1 },
      { chat: () => 0 },
    );
    const amount = await reserved([user(text)]);
    assert.ok(amount >= inputTokens, `${amount} for ${inputTokens}`);
  }
});

void test('tools and calls count in what a question sets aside', async () => {
  const text = TOKEN_SAMPLES.code;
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
  assert.ok((await reserved(calling)) - plain >= CODE_TOKENS * 2);
  const tools = [{ name: 'write', parameters: JSON.stringify({ text }) }];
  const offered = await bound(
    { messages: [user('hi')], tools, maxTokens: 1 },
    MODEL,
  ).inputTokens();
  assert.ok(offered - plain >= CODE_TOKENS);
  assert.ok(
    offered >=
      conversationBytes({ messages: [user('hi')], tools }) /
        DECLARED_ESTIMATE.bytesPerToken,
  );
});

void test('a short question sets aside what its provider may add around it', async () => {
  const messages = [user('Hi')];
  assert.equal(await reserved(messages), bytes(messages));
  const typical = [user(atLeast(TOKEN_SAMPLES.english, SHORT))];
  const counted = await reserved(typical);
  assert.ok(counted > bytes(typical) / 4 + 1000 && counted < bytes(typical));
});

void test('a seller never asks more for many small tools than a buyer sets aside', async () => {
  const input = {
    messages: [user('Hi')],
    tools: Array.from({ length: 128 }, (_, index) => ({
      name: `t${index}`,
      parameters: '{}',
    })),
    maxTokens: 1,
  };
  const inputTokens = await bound(input, MODEL).inputTokens();
  assert.ok((await leastPaidInputTokens(input)) <= inputTokens);
});
