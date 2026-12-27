import assert from 'node:assert/strict';
import { test } from 'node:test';

import { recountSessionInput } from '@gyblos/core/session-input';
import {
  CONTROL_METERING_MODES,
  MODEL_IDS,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { batchStreamFixture } from './support/batch-stream-fixture';

const METER = { chat: () => 4, output: () => 0 };

async function quoteAt(
  level: (typeof REASONING_LEVELS)[keyof typeof REASONING_LEVELS],
  meteringMode: (typeof CONTROL_METERING_MODES)[keyof typeof CONTROL_METERING_MODES],
  modelId?: string,
) {
  const { request } = await batchStreamFixture(level);
  const { quote, input } = request.params;
  const selection = modelId
    ? { ...quote.offer.selection, modelId, variant: null, quantization: null }
    : quote.offer.selection;
  return {
    quote: { ...quote, offer: { ...quote.offer, meteringMode, selection } },
    input,
  };
}

void test('recounted metering refuses a non-off quote before anything is reserved', async () => {
  const { quote, input } = await quoteAt(
    REASONING_LEVELS.HIGH,
    CONTROL_METERING_MODES.RECOUNTED,
  );
  await assert.rejects(recountSessionInput(quote, input, METER), {
    code: PAID_EXECUTION_CODES.UNSUPPORTED,
  });
});

void test('recounted metering accepts an off quote', async () => {
  const { quote, input } = await quoteAt(
    REASONING_LEVELS.OFF,
    CONTROL_METERING_MODES.RECOUNTED,
  );
  assert.equal((await recountSessionInput(quote, input, METER)).inputTokens, 4);
});

void test('declared metering may carry a non-off quote for an unpinned model', async () => {
  const { quote, input } = await quoteAt(
    REASONING_LEVELS.HIGH,
    CONTROL_METERING_MODES.DECLARED,
    MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214,
  );
  await recountSessionInput(quote, input, {
    ...METER,
    chat: () => assert.fail('declared metering must not recount the prompt'),
  });
});

void test('metering mode matches pinned tokenizer support at the execution input boundary', async () => {
  const declaredPinned = await quoteAt(
    REASONING_LEVELS.OFF,
    CONTROL_METERING_MODES.DECLARED,
  );
  await assert.rejects(
    () =>
      recountSessionInput(declaredPinned.quote, declaredPinned.input, METER),
    {
      code: PAID_EXECUTION_CODES.UNSUPPORTED,
    },
  );
  const recountedUnpinned = await quoteAt(
    REASONING_LEVELS.OFF,
    CONTROL_METERING_MODES.RECOUNTED,
    MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214,
  );
  await assert.rejects(
    () =>
      recountSessionInput(
        recountedUnpinned.quote,
        recountedUnpinned.input,
        METER,
      ),
    { code: PAID_EXECUTION_CODES.UNSUPPORTED },
  );
});
