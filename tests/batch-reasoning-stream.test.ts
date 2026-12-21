import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DECLARED_METER } from '@gyblos/node/free-meter';
import {
  CONTROL_METERING_MODES,
  ENGINE_DONE_REASONS,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import {
  batchConversation,
  CONVERSATION_INPUT,
} from './support/batch-conversation';
import {
  DECLARED_MODEL,
  DECLARED_SELECTION,
} from './support/batch-declared-seller';

function useDeclaredModel(
  offers: Awaited<ReturnType<typeof batchConversation>>['offers'],
) {
  offers.live.selection = DECLARED_SELECTION;
  offers.live.model = DECLARED_MODEL;
  offers.live.offer = {
    ...offers.live.offer,
    modelId: DECLARED_SELECTION.modelId,
  };
}

void test('a buyer refuses a high quote until it can show streamed reasoning', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  f.offers.live.meter = DECLARED_METER;
  f.offers.live.meteringMode = CONTROL_METERING_MODES.DECLARED;
  useDeclaredModel(f.offers);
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
  await assert.rejects(
    f.buyer().execute(
      await f.quote(1, {
        reasoning: REASONING_LEVELS.HIGH,
        meteringMode: CONTROL_METERING_MODES.DECLARED,
        selection: DECLARED_SELECTION,
        model: DECLARED_MODEL,
      }),
      CONVERSATION_INPUT,
      new AbortController().signal,
      async (text: string) => {
        chunks.push(text);
      },
    ),
    { code: PAID_EXECUTION_CODES.UNSUPPORTED },
  );
  assert.deepEqual(chunks, []);
});

void test('an off quote never streams reasoning, even when its engine emits it', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  f.offers.live.meter = DECLARED_METER;
  f.offers.live.meteringMode = CONTROL_METERING_MODES.DECLARED;
  useDeclaredModel(f.offers);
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
  await assert.rejects(
    f.buyer().execute(
      await f.quote(1, {
        reasoning: REASONING_LEVELS.OFF,
        meteringMode: CONTROL_METERING_MODES.DECLARED,
        selection: DECLARED_SELECTION,
        model: DECLARED_MODEL,
      }),
      CONVERSATION_INPUT,
      new AbortController().signal,
      async () => {},
    ),
    { code: PAID_EXECUTION_CODES.ENGINE },
  );
});
