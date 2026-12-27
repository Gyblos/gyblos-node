import assert from 'node:assert/strict';
import { test } from 'node:test';

import { qwenStablePrefixTracker } from '@gyblos/engine-ollama/checkpoint-prefix';
import type { StableTokenPrefix } from '@gyblos/protocol/engine';

function oracle(
  count: (text: string) => number,
  text: string,
  targetTokens?: number,
): StableTokenPrefix {
  const boundaries: number[] = [];
  for (const match of text.matchAll(/[A-Za-z0-9] /g))
    boundaries.push(match.index + 1);
  if (!boundaries.length) return { characters: 0, tokens: 0 };
  let low = 0;
  let high = boundaries.length - 1;
  if (targetTokens !== undefined) {
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (count(text.slice(0, boundaries[middle])) >= targetTokens)
        high = middle;
      else low = middle + 1;
    }
  } else low = high;
  const characters = boundaries[low]!;
  return { characters, tokens: count(text.slice(0, characters)) };
}
const words = (text: string) => text.split(' ').filter(Boolean).length;
function compare(
  tracker: ReturnType<typeof qwenStablePrefixTracker>,
  count: (text: string) => number,
  text: string,
) {
  for (const target of [undefined, 0, 1, 2, 3, 7, 31, 64, 1000])
    assert.deepEqual(
      tracker.stablePrefix(text, target),
      oracle(count, text, target),
      `${JSON.stringify(text)} target ${target}`,
    );
}
void test('a checkpoint tracker exactly matches stateless certified frontiers across fragments', () => {
  const tracker = qwenStablePrefixTracker(words);
  let text = '';
  for (const piece of [
    'inter',
    'nationalization ',
    'we',
    "'re",
    ' safe ',
    'a\u0301 ',
    '<|im_start',
    '|> ',
    '你好 ',
    'x1',
    '999 ',
    '\nnext ',
    'tail',
  ]) {
    text += piece;
    compare(tracker, words, text);
  }
});

void test('target-only checkpoint trackers exactly match stateless frontier searches', () => {
  const tracker = qwenStablePrefixTracker(words);
  let text = '';
  for (const piece of [
    'inter',
    'nationalization ',
    'we',
    "'re",
    ' safe ',
    'á ',
    '<|im_start',
    '|> ',
    ' ',
    'x1',
    '999 ',
    'tail',
  ]) {
    text += piece;
    for (const target of [0, 1, 2, 3, 7, 31, 64, 1000])
      assert.deepEqual(
        tracker.stablePrefix(text, target),
        oracle(words, text, target),
      );
  }
});

void test('coherent truncation and divergent restart keep exact frontier semantics', () => {
  const tracker = qwenStablePrefixTracker(words);
  compare(tracker, words, 'aa bb cc dd ');
  compare(tracker, words, 'aa ');
  compare(tracker, words, 'aa bb ');
  compare(tracker, words, 'aa bb cc dd ');
  compare(tracker, words, 'aa x ');
  compare(tracker, words, 'aa x yy ');
});
void test('text without a certified boundary keeps the empty frontier', () => {
  const tracker = qwenStablePrefixTracker(words);
  for (const text of [
    '',
    'abcdef',
    'internationa',
    '你好世界',
    '<|im_start',
    'a\u0301',
  ])
    compare(tracker, words, text);
});
void test('certified pieces are tokenized once across repeated and growing queries', () => {
  let calls = 0;
  let characters = 0;
  const count = (text: string) => {
    calls++;
    characters += text.length;
    return words(text);
  };
  const tracker = qwenStablePrefixTracker(count);
  let output = '';
  for (let index = 0; index < 256; index++) {
    output += `w${index} `;
    tracker.stablePrefix(output, index + 1);
    tracker.stablePrefix(output, index + 1);
  }
  const final = tracker.stablePrefix(output);
  assert.equal(final.tokens, 256);
  assert.equal(calls, 256);
  assert.ok(
    characters <= output.length,
    `expected near-linear tokenization, counted ${characters} of ${output.length}`,
  );
});

void test('untargeted checkpoint frontiers tokenize each new output span once', () => {
  let calls = 0;
  let characters = 0;
  const count = (text: string) => {
    calls++;
    characters += text.length;
    return words(text);
  };
  const tracker = qwenStablePrefixTracker(count);
  let output = '';
  for (let checkpoint = 0; checkpoint < 8; checkpoint++) {
    for (let index = 0; index < 64; index++)
      output += `w${checkpoint * 64 + index} `;
    assert.equal(tracker.stablePrefix(output).tokens, (checkpoint + 1) * 64);
  }
  assert.equal(calls, 8);
  assert.ok(
    characters <= output.length,
    `expected one span per checkpoint, counted ${characters} of ${output.length}`,
  );
});

void test('checkpoint tracker bounds reject the same invalid target shapes', () => {
  const tracker = qwenStablePrefixTracker(words);
  for (const target of [-1, Number.NaN, 1.5, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => tracker.stablePrefix('aa ', target), RangeError);
});
