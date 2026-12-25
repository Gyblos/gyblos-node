import assert from 'node:assert/strict';
import { test } from 'node:test';

import { textTokenBounds } from '@gyblos/core/text-tokens';

import { readLetters } from './support/read-letters';
import { TOKEN_COUNTS, TOKENIZERS } from './support/token-counts';
import { TOKEN_SAMPLES } from './support/token-samples';

const LOOPS = [
  ['maybe', 3000, 1799],
  ['hello', 3000, 600],
  ['return', 3000, 500],
  ['ab', 3000, 1500],
  ['x', 3000, 1500],
  ['bardash ', 3000, 1125],
  ['huldee ', 3000, 1714],
  ['maybemaybemaybem ', 3000, 1588],
  ['maybemaybemaybemaybemayb_', 3000, 1800],
  ['\uc548\ub155', 1800, 2700],
] as const;
const MOST_TIMES_REAL = {
  english: 2,
  spanish: 2,
  code: 2,
  hindi: 2.6,
} as const;
const bytes = (text: string) => Buffer.byteLength(text);
const samples = Object.entries(TOKEN_COUNTS).map(([name, recorded]) => ({
  name,
  ...recorded,
  text: TOKEN_SAMPLES[name as keyof typeof TOKEN_SAMPLES],
}));
const covers = (name: string, counts: readonly number[], tokens: number) => {
  for (const [index, count] of counts.entries())
    assert.ok(
      tokens >= count,
      `${name}: ${tokens} for ${count} in ${TOKENIZERS[index]}`,
    );
};

void test('no tokenizer counts more than the credible tokens of real content', () => {
  assert.equal(samples.length, Object.keys(TOKEN_SAMPLES).length);
  for (const { name, text, counts } of samples)
    covers(name, counts, textTokenBounds(text).credible);
});

void test('no tokenizer counts more than the credible tokens of a model stuck in a loop', () => {
  for (const [unit, characters, most] of LOOPS) {
    const text = unit.repeat(characters).slice(0, characters);
    for (const [before, after] of [
      ['', ''],
      ['The answer is ', '\nand then it ends.'],
    ]) {
      const { credible, ceiling } = textTokenBounds(before + text + after);
      assert.ok(credible >= most, `${unit}: ${credible} for ${most}`);
      assert.ok(credible <= ceiling, unit);
    }
  }
});

void test('a loop inside an answer raises only its own part', () => {
  const plain = TOKEN_SAMPLES.english;
  const loop = 'maybe'.repeat(100);
  const mixed = textTokenBounds(`${plain}\n${loop}\n${plain}`).credible;
  const alone =
    2 * textTokenBounds(plain).credible + textTokenBounds(loop).credible;
  assert.ok(Math.abs(mixed - alone) <= 6, `${mixed} for ${alone}`);
});

void test('no tokenizer counts more than the ceiling of any sample', () => {
  for (const { name, text, counts } of samples) {
    const { credible, ceiling } = textTokenBounds(text);
    covers(name, counts, ceiling);
    assert.ok(credible <= ceiling, name);
    assert.ok(
      ceiling <= Math.max(bytes(text), bytes(text.normalize('NFC'))),
      name,
    );
  }
});

void test('credible tokens of prose and code stay near what models count', () => {
  for (const [name, most] of Object.entries(MOST_TIMES_REAL)) {
    const sample = samples.find((item) => item.name === name);
    assert.ok(sample);
    const [low = 0, high = 0] = [...sample.counts]
      .sort((a, b) => a - b)
      .slice(2, 4);
    const { credible } = textTokenBounds(sample.text);
    assert.ok(credible <= ((low + high) / 2) * most, `${name}: ${credible}`);
  }
});

void test('a longer text of the same kind counts in proportion', () => {
  for (const { name, text } of samples) {
    const { ceiling } = textTokenBounds(text);
    const long = textTokenBounds(`${text}\n`.repeat(20)).ceiling;
    assert.ok(long >= ceiling * 19.5 && long <= ceiling * 21, name);
  }
});

void test('the bounds of each sample keep their values', () => {
  for (const { name, text, likely, credible, ceiling } of samples)
    assert.deepEqual(
      textTokenBounds(text),
      { likely, credible, ceiling },
      name,
    );
});

void test('a longer run of marks is composed in more pieces, not in longer ones', (t) => {
  const pieces = (size: number) =>
    readLetters(t, 'normalize', () =>
      textTokenBounds(`a${'\u0301\u0316'.repeat(size)}`),
    );
  const short = pieces(4096);
  const long = pieces(64 * 1024);
  assert.ok(short.length > 1);
  assert.ok(long.length > short.length);
  assert.equal(Math.max(...long), Math.max(...short));
});

void test('an empty text holds no tokens', () => {
  assert.deepEqual(textTokenBounds(''), { likely: 0, credible: 0, ceiling: 0 });
});
