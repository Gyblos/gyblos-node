import assert from 'node:assert/strict';
import { test } from 'node:test';

import { textTokenBounds } from '@gyblos/core/text-tokens';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import { createDeclaredEstimate } from '@gyblos/node/declared-estimate';
import { runningUsage, uncountedAnswer } from '@gyblos/node/stopped-generation';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';

import answers from './fixtures/dense-answers.json' with { type: 'json' };
import {
  INTRO,
  LIMA,
  ONE,
  openAiEnd,
  sse,
  streamed,
  TOOLS,
} from './support/two-call-stream';

const TEXT = 6;
const SECOND = 14;
const DENSE = answers.find(({ kind }) => kind === 'digits')!;
const DIGITS = JSON.stringify({ digits: DENSE.text });
const CALL = DENSE.tokens.qwen;
const PLAIN = JSON.stringify({
  note: 'the meeting moves to the small room next to the garden',
});
const input = {
  messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hello' }],
  maxTokens: 4000,
  tools: TOOLS,
  options: ONE,
};
const held = (call: string) =>
  textTokenBounds(INTRO + 'get_time' + call).likely;

const counted = (delta: unknown, completion_tokens?: number) =>
  sse({
    choices: [{ index: 0, delta, finish_reason: null }],
    ...(completion_tokens && {
      usage: { prompt_tokens: 40, completion_tokens },
    }),
  });
const called = (index: number, text: string, tokens?: number) =>
  counted(
    {
      tool_calls: [
        {
          index,
          id: `c${index}`,
          function: { name: 'get_time', arguments: text },
        },
      ],
    },
    tokens,
  );

async function billed(events: readonly string[]) {
  let text = '';
  const { respond } = streamed([...events, ...openAiEnd()]);
  const engine = createOpenAiEngine(
    {
      base: 'http://127.0.0.1:9/v1',
      model: 'm',
      contextTokens: 8192,
      recountable: false,
    },
    async () => respond(),
  );
  const running = runningUsage(() => ({ text }));
  const answer = await engine.generate({
    ...input,
    onRunningUsage: running.onRunningUsage,
    onText: async (piece) => {
      text += piece;
    },
  });
  assert.equal(answer.toolCalls?.length, 1);
  assert.equal(answer.uncounted, true);
  const live = {
    estimate: createDeclaredEstimate(),
    model: { contextTokens: 8192 },
  };
  return uncountedAnswer(live, input, running).usage(answer)?.outputTokens;
}

void test('a dense first call is billed at the count the provider gave when it ended', async () => {
  assert.equal(
    await billed([
      counted({ content: INTRO }, TEXT),
      called(0, DIGITS, TEXT + CALL),
      called(1, LIMA, TEXT + CALL + SECOND),
    ]),
    TEXT + CALL,
  );
});

void test('a plain first call is billed at the count the provider gave when it ended', async () => {
  assert.equal(
    await billed([
      counted({ content: INTRO }, TEXT),
      called(0, PLAIN, TEXT + SECOND),
      called(1, LIMA, TEXT + 2 * SECOND),
    ]),
    TEXT + SECOND,
  );
});

void test('a count that already has the second call bills the text and the first call by their length', async () => {
  for (const call of [DIGITS, PLAIN])
    for (const events of [
      [counted({ content: INTRO }, 3900), called(0, call), called(1, LIMA)],
      [
        counted({ content: INTRO }, TEXT),
        called(0, call, 3900),
        called(1, LIMA, 3900),
      ],
    ])
      assert.equal(await billed(events), held(call));
});

void test('a count from the middle of the first call is not taken for the whole call', async () => {
  const middle = DIGITS.length / 2;
  const tokens = await billed([
    counted({ content: INTRO }, TEXT),
    called(0, DIGITS.slice(0, middle), 20),
    counted({
      tool_calls: [
        { index: 0, function: { arguments: DIGITS.slice(middle) } },
        { index: 1, id: 'c1', function: { name: 'get_time', arguments: LIMA } },
      ],
    }),
  ]);
  assert.equal(tokens, TEXT + Math.floor(('get_time' + DIGITS).length / 5));
});
