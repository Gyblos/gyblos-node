import assert from 'node:assert/strict';
import { test } from 'node:test';

import { LOOP_SEARCH } from '@gyblos/core/constants';
import { loopsOf, textTokenSteps } from '@gyblos/core/text-tokens';

import { TOKEN_SAMPLES } from './support/token-samples';

const LOOP = /([^]{1,32}?)\1{2,}/gu;
const { windowLetters } = LOOP_SEARCH;
const SPLITS = 104;
const MIB = 1024 * 1024;
const found = (text: string) => [...loopsOf(text)].filter(Boolean);

function mixer(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return (state >>> 8) % below;
  };
}
function mixed(seed: number, letters: readonly string[], length: number) {
  const next = mixer(seed);
  let text = '';
  while (text.length < length) {
    const part = Array.from(
      { length: 1 + next(32) },
      () => letters[next(letters.length)]!,
    ).join('');
    text += part.repeat(next(4) ? 1 : 1 + next(200));
  }
  return text;
}
function unrepeated(length: number) {
  let text = 'a';
  while (text.length < length)
    text += text.replace(/[ab]/g, (letter) => (letter === 'a' ? 'b' : 'a'));
  return text.slice(0, length);
}

void test('the search in windows finds the same repeated text as one search', () => {
  const alphabets = [
    ['a', 'b'],
    ['a', '😀', 'ñ', '\n'],
    [...'abcdefghij 😀中'],
  ];
  const before = unrepeated(windowLetters + 4);
  const texts = [
    ...Object.values(TOKEN_SAMPLES).map((text) => text),
    'a'.repeat(3 * windowLetters),
    '😀'.repeat(windowLetters),
    ...alphabets.flatMap((letters) =>
      Array.from({ length: 6 }, (_, seed) =>
        mixed(seed + 1, letters, 3 * windowLetters),
      ),
    ),
    ...['😀b', '0123456789abcdef0123456789ABCDEF'].flatMap((loop) =>
      Array.from(
        { length: SPLITS },
        (_, index) => before.slice(SPLITS - index) + loop.repeat(4) + 'end',
      ),
    ),
  ];
  for (const [index, text] of texts.entries())
    assert.deepEqual(
      found(text),
      Array.from(text.matchAll(LOOP), ([loop]) => loop),
      `text ${index}`,
    );
});

void test('the count of 1 MiB without repeated text never holds up other work', () => {
  const steps = textTokenSteps(unrepeated(MIB));
  let longest = 0;
  for (let done = false; !done;) {
    const before = process.threadCpuUsage().user;
    done = Boolean(steps.next().done);
    longest = Math.max(longest, process.threadCpuUsage().user - before);
  }
  assert.ok(longest < 100_000, `${longest} microseconds`);
});
