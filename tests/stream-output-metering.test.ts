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
      return {
        count: (text) => {
          const incremental = counter.count(text);
          assert.equal(incremental, words(text));
          return incremental;
        },
      };
    },
    delivered: () => 1,
    usage: () => undefined,
  };
  return meter;
}

function meterWithoutCounter(counted: number[]): FreeMeter {
  const meter = meterWithCounter(counted);
  delete meter.streamCounter;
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
  for (const piece of pieces) {
    full += piece;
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
    1000000,
    controller.signal,
    async () => {},
  );
  const big = 'word '.repeat(2000);
  await output.onText(big);
  output.stop();
  assert.ok(big.length > 8192);
  assert.ok(counted.length > 2, 'intermediate prefix counts never ran');
  const total = counted.reduce((a, b) => a + b, 0);
  assert.ok(
    total < big.length * 6,
    `expected near-linear tokenization cost, got ${total}`,
  );
});

void test('stream counter stays exact for non-monotonic queries around certification', () => {
  const counter = qwenStreamCounter(words);
  const combined = 'aa bb cc dd ee ff ';
  const longest = counter.count(combined);
  assert.equal(longest, words(combined));
  assert.equal(counter.count('aa bb '), words('aa bb '));
  assert.equal(counter.count('aa bb cc '), words('aa bb cc '));
  assert.equal(counter.count(combined), words(combined));
  assert.equal(counter.count('aa '), words('aa '));
  assert.equal(counter.count(combined), words(combined));
});
