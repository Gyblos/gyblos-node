import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DECLARED_METER } from '@gyblos/node/free-meter';
import {
  CONTROL_METERING_MODES,
  ENGINE_DONE_REASONS,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { blockProduct } from './support/batch-block-product';
import {
  batchConversation,
  CONVERSATION_INPUT,
} from './support/batch-conversation';
import {
  DECLARED_MODEL,
  DECLARED_SELECTION,
  useDeclaredModel,
} from './support/batch-declared-seller';

void test('a buyer delivers reasoning separately on a high quote', async (t) => {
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
  await f.buyer().execute(
    await f.quote(1, {
      reasoning: REASONING_LEVELS.HIGH,
      meteringMode: CONTROL_METERING_MODES.DECLARED,
      selection: DECLARED_SELECTION,
      model: DECLARED_MODEL,
    }),
    CONVERSATION_INPUT,
    new AbortController().signal,
    async (text, reasoning) => {
      chunks.push(reasoning ? 'reasoning:' + text : text);
    },
  );
  assert.deepEqual(chunks, ['reasoning:think', 'ok']);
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

void test('a buyer that can stop the answer still receives reasoning marked as reasoning', async (t) => {
  const f = await blockProduct({
    blocks: false,
    declared: true,
    stopping: () => ({ halt: new AbortController().signal }),
    offer(offers) {
      offers.live.meter = DECLARED_METER;
      offers.live.meteringMode = CONTROL_METERING_MODES.DECLARED;
      useDeclaredModel(offers);
      offers.live.offer.reasoning = [
        REASONING_LEVELS.OFF,
        REASONING_LEVELS.HIGH,
      ];
    },
  });
  t.after(f.close);
  f.offers.generate(async (input) => {
    await input.onReasoning?.('think');
    await input.onText?.('ok');
    return {
      text: 'ok',
      reasoning: 'think',
      finishReason: ENGINE_DONE_REASONS.STOP,
      usage: {
        inputTokens: 2,
        outputTokens: 7,
        totalDurationNs: 0,
        loadDurationNs: 0,
        inputDurationNs: 0,
        outputDurationNs: 0,
      },
    };
  });
  const chunks: string[] = [];
  const result = await f.buyer.execute(
    await f.offers.quote(1, {
      reasoning: REASONING_LEVELS.HIGH,
      meteringMode: CONTROL_METERING_MODES.DECLARED,
      selection: DECLARED_SELECTION,
      model: DECLARED_MODEL,
    }),
    f.offers.input,
    undefined,
    async (text, reasoning) => {
      chunks.push(reasoning ? 'reasoning:' + text : text);
    },
  );
  assert.deepEqual(chunks, ['reasoning:think', 'ok']);
  assert.equal(result.text, 'ok');
  for (const side of [f.f.buyer, f.f.seller()])
    assert.equal(side.snapshot().reservedAtomic, '0');
});
