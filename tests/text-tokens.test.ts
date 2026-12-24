import assert from 'node:assert/strict';
import { test } from 'node:test';

import { textTokenBounds } from '@gyblos/core/text-tokens';

import { TOKEN_COUNTS, TOKENIZERS } from './support/token-counts';
import { TOKEN_SAMPLES } from './support/token-samples';

const BUILT_ON_PURPOSE = [
  'joinedLatin',
  'joinedWords',
  'joinedCyrillic',
  'capitalPairs',
  'kana',
  'rareLetters',
  'composedHebrew',
  'capitalisedCyrillic',
];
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
    if (!BUILT_ON_PURPOSE.includes(name))
      covers(name, counts, textTokenBounds(text).credible);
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
  for (const { name, text, credible, ceiling } of samples)
    assert.deepEqual(textTokenBounds(text), { credible, ceiling }, name);
});

void test('a long run of marks is counted in time that grows with its size', () => {
  const marks = (size: number) => `a${'\u0301\u0316'.repeat(size)}`;
  const timed = (text: string) => {
    const started = performance.now();
    textTokenBounds(text);
    return performance.now() - started;
  };
  timed(marks(4096));
  assert.ok(timed(marks(64 * 1024)) < 1500);
});

void test('an empty text holds no tokens', () => {
  assert.deepEqual(textTokenBounds(''), { credible: 0, ceiling: 0 });
});
