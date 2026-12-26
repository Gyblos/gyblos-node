import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { INPUT_RESERVE } from '@gyblos/core/constants';
import { inputReserve } from '@gyblos/core/input-reserve';
import { textTokenSteps } from '@gyblos/core/text-tokens';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import type { ToolChatMessage } from '@gyblos/protocol/tools';

import { TOKEN_SAMPLES } from './support/token-samples';

const { rememberedLetters, rememberedReaders, rememberedTexts } = INPUT_RESERVE;
const BUYER_CHECKS = 7;
const long = (name: string) => name.padEnd(rememberedLetters, `${name} text `);
const asked = (...texts: string[]) => ({
  messages: texts.map((content): ToolChatMessage => ({
    role: FREE_CHAT_ROLES.USER,
    content,
  })),
});

function counting() {
  const counts: string[] = [];
  const { reserved, leastPaid } = inputReserve(function* (text) {
    if (text.length >= rememberedLetters) counts.push(text);
    return yield* textTokenSteps(text);
  });
  return { counts, reserved, leastPaid };
}

void test('a question checked many times counts each long text once', async () => {
  const { counts, reserved, leastPaid } = counting();
  const texts = [long('first'), 'short', long('second')];
  for (let check = 0; check < BUYER_CHECKS; check++) {
    await reserved(asked(...texts));
    await leastPaid(asked(...texts));
  }
  assert.deepEqual(counts, [texts[0], texts[2]]);
});

void test('the next step of a conversation counts only what it adds', async () => {
  const { counts, reserved } = counting();
  const history = Array.from({ length: 30 }, (_, step) => long(`step ${step}`));
  await reserved(asked(...history));
  counts.length = 0;
  await reserved(asked(...history, long('new step')));
  assert.deepEqual(counts, [long('new step')]);
});

const EMOJI = '\u{1F469}\u{1F3FD}\u200D\u{1F4BB}\u{1F600}';
const RARE_TEXTS = {
  emoji: EMOJI,
  'emoji cut before its second half': `code \uD83D`,
  'emoji cut after its first half': `\uDE00 code`,
  'halves in the wrong order': '\uDE00\uD83D',
  'cut between a letter and its accent': 'cafe\u0301 e',
  'accents alone': '\u0301\u0301',
  'Chinese with emoji': `数量${EMOJI}一致`,
  'zero bytes': 'a\u0000b',
};

const recorded = (value: unknown): string[] => {
  if (typeof value === 'string') return [value];
  return value && typeof value === 'object'
    ? Object.values(value).flatMap(recorded)
    : [];
};
const VECTORS = Object.fromEntries(
  ['control-v2-long-input', 'free-execution-v4', 'batch-tools-v4'].map(
    (name) => [
      name,
      recorded(
        JSON.parse(
          readFileSync(
            new URL(
              `../packages/protocol/vectors/${name}.json`,
              import.meta.url,
            ),
            'utf8',
          ),
        ),
      ).join('\n'),
    ],
  ),
);

void test('a remembered count is the count', async () => {
  const { reserved, leastPaid } = counting();
  const texts = { ...TOKEN_SAMPLES, ...RARE_TEXTS, ...VECTORS };
  for (const [name, sample] of Object.entries(texts)) {
    const times = Math.ceil(rememberedLetters / sample.length);
    const input = asked(sample.repeat(times), sample);
    for (let check = 0; check < 2; check++) {
      const fresh = inputReserve();
      assert.equal(await reserved(input), await fresh.reserved(input), name);
      assert.equal(await leastPaid(input), await fresh.leastPaid(input), name);
    }
  }
});

void test('texts that differ only in half a character are not confused', async () => {
  const { counts, reserved } = counting();
  const texts = ['\uD83D', '\uD83E', '\uFFFD'].map((end) => long('cut') + end);
  for (const text of texts) await reserved(asked(text));
  assert.deepEqual(counts, texts);
});

void test('a seller never uses for one buyer what it counted for another', async () => {
  const { counts, reserved } = counting();
  const input = asked(long('same'));
  for (const buyer of ['one', 'two', 'one', 'two'])
    await reserved(input, buyer);
  assert.equal(counts.length, 2);
});

void test('a buyer that fills its memory drops only its own oldest counts', async () => {
  const { counts, reserved } = counting();
  const texts = Array.from({ length: rememberedTexts + 1 }, (_, at) =>
    long(`${at}`),
  );
  const other = asked(long('other'));
  await reserved(other, 'other');
  for (const text of texts) await reserved(asked(text), 'busy');
  counts.length = 0;
  await reserved(other, 'other');
  await reserved(asked(texts.at(-1)!), 'busy');
  assert.deepEqual(counts, []);
  await reserved(asked(texts[0]!), 'busy');
  assert.deepEqual(counts, [texts[0]]);
});

void test('the buyers remembered have a limit and the last to ask stay', async () => {
  const { counts, reserved } = counting();
  const input = asked(long('same'));
  await reserved(input, 'first');
  for (let buyer = 1; buyer < rememberedReaders; buyer++)
    await reserved(input, `${buyer}`);
  await reserved(input, 'first');
  assert.equal(counts.length, rememberedReaders);
  await reserved(input, 'one more');
  await reserved(input, 'first');
  assert.equal(counts.length, rememberedReaders + 1);
  await reserved(input, '1');
  assert.equal(counts.length, rememberedReaders + 2);
});
