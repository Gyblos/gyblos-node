import assert from 'node:assert/strict';
import { test } from 'node:test';

import { textTokenBounds } from '@gyblos/core/text-tokens';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import { createDeclaredEstimate } from '@gyblos/node/declared-estimate';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import {
  runningUsage,
  stoppedResult,
  uncountedAnswer,
} from '@gyblos/node/stopped-generation';
import { FREE_CHAT_ROLES, REASONING_LEVELS } from '@gyblos/protocol/constants';

import answers from './fixtures/dense-answers.json' with { type: 'json' };
import {
  INTRO,
  LIMA,
  ONE,
  openAiEnd,
  sse,
  streamed,
  TOOLS,
  UTC,
} from './support/two-call-stream';

const TEXT = 6;
const CALL = 14;
const input = {
  messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hello' }],
  maxTokens: 20_000,
};
const live = {
  meter: DECLARED_METER,
  estimate: createDeclaredEstimate(),
  model: { contextTokens: 65_536 },
};

const counted = (delta: unknown, completion_tokens: number, hidden: number) =>
  sse({
    choices: [{ index: 0, delta, finish_reason: null }],
    usage: {
      prompt_tokens: 40,
      completion_tokens: completion_tokens + hidden,
      completion_tokens_details: { reasoning_tokens: hidden },
    },
  });
const called = (id: string, zone: string, tokens: number, hidden: number) =>
  counted(
    {
      tool_calls: [
        {
          index: id === 'a' ? 0 : 1,
          id,
          function: { name: 'get_time', arguments: zone },
        },
      ],
    },
    tokens,
    hidden,
  );
function served(events: readonly string[]) {
  const { respond } = streamed(events);
  return createOpenAiEngine(
    {
      base: 'http://127.0.0.1:9/v1',
      model: 'm',
      contextTokens: 65_536,
      recountable: false,
    },
    async () => respond(),
  );
}

async function stoppedAfter(
  text: string,
  tokens: number,
  { size, share, hidden }: { size: number; share: number; hidden: number },
) {
  const letters = [...text];
  const pieces = Array.from(
    { length: Math.ceil((share * letters.length) / size) },
    (_, index) => letters.slice(index * size, (index + 1) * size),
  );
  let sent = 0;
  let received = 0;
  const events = pieces.map((piece) => {
    sent += piece.length;
    received = Math.floor((tokens * sent) / letters.length);
    return counted({ content: piece.join('') }, received, hidden);
  });
  let said = '';
  const running = runningUsage(() => ({ text: said }));
  await assert.rejects(
    served(events).generate({
      ...input,
      onRunningUsage: running.onRunningUsage,
      onText: async (piece) => {
        said += piece;
      },
    }),
  );
  const last = pieces.at(-1)?.join('') ?? '';
  const { usage } = stoppedResult(live, input, 40, { text: said }, running);
  return {
    billed: usage.outputTokens,
    received,
    credible: textTokenBounds(said).credible,
    lastPiece: Buffer.byteLength(last),
  };
}

for (const { kind, text, tokens } of answers) {
  void test(`a stopped ${kind} is not billed for thinking the provider counts and never sends`, async () => {
    for (const count of Object.values(tokens))
      for (const hidden of [100, 500])
        for (const share of [0.1, 0.6]) {
          const { billed, received } = await stoppedAfter(text, count, {
            size: 200,
            share,
            hidden,
          });
          assert.ok(billed <= received, `${billed} for ${received}`);
        }
  });

  void test(`a stopped ${kind} counted piece by piece is billed for all that is credible`, async () => {
    for (const count of Object.values(tokens))
      for (const share of [0.1, 0.3, 0.6]) {
        const { billed, received, credible, lastPiece } = await stoppedAfter(
          text,
          count,
          { size: 4, share, hidden: 0 },
        );
        assert.ok(billed <= received, `${billed} for ${received}`);
        assert.ok(
          billed >= Math.min(received, credible) - lastPiece,
          `${billed} for ${received}`,
        );
      }
  });
}

for (const hidden of [0, 3, 300])
  void test(`the first call is not billed for ${hidden} tokens of thinking the provider never sends`, async () => {
    let said = '';
    const running = runningUsage(() => ({ text: said }));
    const both = TEXT + 2 * CALL;
    const answer = await served([
      counted({ content: INTRO }, TEXT, hidden),
      called('a', UTC, TEXT + CALL - 4, hidden),
      called('b', LIMA, both, hidden),
      ...openAiEnd(),
    ]).generate({
      ...input,
      tools: TOOLS,
      options: ONE,
      onRunningUsage: running.onRunningUsage,
      onText: async (piece) => {
        said += piece;
      },
    });
    const usage = uncountedAnswer(live, input, running).usage(answer);
    assert.equal(usage?.outputTokens, TEXT + CALL - 4);
  });

void test('thinking the provider sends stays in the live count', async () => {
  const said = { text: '', reasoning: '' };
  const running = runningUsage(() => said);
  await assert.rejects(
    served([
      counted({ reasoning_content: INTRO }, 0, TEXT),
      counted({ content: INTRO }, TEXT, TEXT),
    ]).generate({
      ...input,
      reasoning: REASONING_LEVELS.LOW,
      onRunningUsage: running.onRunningUsage,
      onReasoning: async (piece) => {
        said.reasoning += piece;
      },
      onText: async (piece) => {
        said.text += piece;
      },
    }),
  );
  const { usage } = stoppedResult(live, input, 40, said, running);
  assert.equal(usage.outputTokens, 2 * TEXT);
});
