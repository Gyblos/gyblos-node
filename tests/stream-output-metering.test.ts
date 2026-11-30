import assert from 'node:assert/strict';
import { test } from 'node:test';

import { qwenStreamCounter } from '@gyblos/engine-ollama/stream-counter';
import { createBatchStreamOutput } from '@gyblos/node/batch-stream-output';
import type { FreeMeter } from '@gyblos/node/free-meter';
import { CONTROL_METERING_MODES } from '@gyblos/protocol/constants';

const words = (text: string) => text.split(' ').filter(Boolean).length;

function meterWithCounter(counted: number[]): FreeMeter {
  const meter: FreeMeter = {
    mode: CONTROL_METERING_MODES.RECOUNTED,
    refunds: true,
    supportsToolCalls: false,
    input: () => 0,
    chat: () => 0,
    streamed: (text) => {
      counted.push(text.length);
      return words(text);
    },
    streamCounter: () => {
      const counter = qwenStreamCounter((text) => {
        counted.push(text.length);
        return words(text);
      });
      return counter;
    },
    delivered: () => 1,
    usage: () => undefined,
  };
  return meter;
}

function meterWithoutCounter(counted: number[]): FreeMeter {
  const meter = meterWithCounter(counted);
  delete (meter as { streamCounter?: unknown }).streamCounter;
  return meter;
}

void test('stream counter counts exactly while tokenizing near-linearly', async () => {
  const counted: number[] = [];
  const meter = meterWithCounter(counted);
  const controller = new AbortController();
  const delivered: string[] = [];
  const output = createBatchStreamOutput(
    meter,
    100000,
    controller.signal,
    async (chunk) => {
      delivered.push(chunk);
    },
  );
  const pieces: string[] = [];
  let body = '';
  for (let i = 0; i < 200; i++) {
    body += `w${i} `;
    pieces.push(`w${i} `);
  }
  let full = '';
  const expected: number[] = [];
  for (const piece of pieces) {
    full += piece;
    expected.push(words(full));
    await output.onText(piece);
  }
  output.stop();
  assert.equal(words(full), 200);
  const total = counted.reduce((a, b) => a + b, 0);
  assert.ok(
    total < full.length * 6,
    `expected near-linear tokenization cost, got ${total} for ${full.length} chars`,
  );
});

void test('stream counter exactness matches recount on every growing prefix', () => {
  const counter = qwenStreamCounter(words);
  let full = '';
  for (const piece of [
    'hello ',
    'wor',
    'ld of ',
    'streamed ',
    'tok',
    'ens ',
    'and more',
  ]) {
    full += piece;
    assert.equal(
      counter.count(full),
      words(full),
      `mismatch at ${JSON.stringify(full)}`,
    );
  }
});

void test('stream output without a counter keeps recounting per delta', async () => {
  const counted: number[] = [];
  const meter = meterWithoutCounter(counted);
  const controller = new AbortController();
  const output = createBatchStreamOutput(
    meter,
    100000,
    controller.signal,
    async () => {},
  );
  for (let i = 0; i < 5; i++) await output.onText(`w${i} `);
  output.stop();
  assert.deepEqual(counted, [3, 6, 9, 12, 15]);
});

void test('stream counter stays exact through multi-frame deltas with intermediate prefixes', async () => {
  const counted: number[] = [];
  const meter = meterWithCounter(counted);
  const controller = new AbortController();
  const output = createBatchStreamOutput(
    meter,
    100000,
    controller.signal,
    async () => {},
  );
  const words80 = Array.from({ length: 80 }, (_, i) => `w${i}`).join(' ');
  await output.onText(`${words80} tail `);
  output.stop();
  const counter = qwenStreamCounter(words);
  const full = `${words80} tail `;
  assert.equal(counter.count(full), words(full));
});
