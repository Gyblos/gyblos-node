import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DECLARED_METER } from '@gyblos/node/free-meter';
import {
  CONTROL_METERING_MODES,
  ENGINE_DONE_REASONS,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';

import {
  batchConversation,
  CONVERSATION_INPUT,
} from './support/batch-conversation';

void test('a high quote streams reasoning before the answer, and the terminal repeats both', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  f.offers.live.meter = DECLARED_METER;
  f.offers.live.meteringMode = CONTROL_METERING_MODES.DECLARED;
  f.offers.live.offer.reasoning = [REASONING_LEVELS.OFF, REASONING_LEVELS.HIGH];
  f.offers.generate(async (input) => {
    await input.onReasoning?.('think');
    await input.onText?.('ok');
    return {
      text: 'ok',
      reasoning: 'think',
      finishReason: ENGINE_DONE_REASONS.STOP,
      usage: {
        inputTokens: 12,
        outputTokens: 1,
        totalDurationNs: 0,
        loadDurationNs: 0,
        inputDurationNs: 0,
        outputDurationNs: 0,
      },
    };
  });
  const chunks: string[] = [];
  const run = await f.buyer().execute(
    await f.quote(1, {
      reasoning: REASONING_LEVELS.HIGH,
      meteringMode: CONTROL_METERING_MODES.DECLARED,
    }),
    CONVERSATION_INPUT,
    new AbortController().signal,
    async (text: string) => {
      chunks.push(text);
    },
  );
  assert.deepEqual(chunks, ['ok']);
  assert.equal(run.value.text, 'ok');
  assert.equal(Reflect.get(run.value, 'reasoning'), 'think');
});
