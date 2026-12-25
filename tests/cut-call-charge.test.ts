import assert from 'node:assert/strict';
import { test } from 'node:test';

import { endedToolAnswer } from '@gyblos/core/engine-tools';
import { textTokenBounds } from '@gyblos/core/text-tokens';
import {
  boundDeclaredUsage,
  overbilledKind,
} from '@gyblos/node/declared-usage';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';

import answers from './fixtures/dense-answers.json' with { type: 'json' };
import { readLetters } from './support/read-letters';

const MAX_TOKENS = 8192;
const TEXT =
  'I looked at the project and the loader reads its rows from one data file, so the simplest change is to write that file with the values you described. '.repeat(
    6,
  );
const QUESTION = {
  messages: [{ role: FREE_CHAT_ROLES.USER, content: 'Write the file.' }],
  maxTokens: MAX_TOKENS,
};
const TEXT_TOKENS = 195;
const EMPTY_USAGE = {
  totalDurationNs: 0,
  loadDurationNs: 0,
  inputDurationNs: 0,
  outputDurationNs: 0,
};
const TEXT_MOST = textTokenBounds(TEXT).credible;
const CUT_TOKENS = 33;
const CALLS = [
  { arguments: TEXT.slice(0, 150), tokens: CUT_TOKENS, within: 0.15 },
  { arguments: TEXT, tokens: TEXT_TOKENS, within: 0.4 },
];
const MOST_BELOW: Record<string, number> = { hindi: 0.4, hashtags: 0.25 };
const LETTERS_PER_TOKEN = {
  code: 3.67,
  Chinese: 1.68,
  base64: 1.35,
  hex: 1.14,
  'an SVG path': 1.04,
  'a CSV of numbers': 1.04,
};

const cut = (
  { text = TEXT, reasoning = '' }: { text?: string; reasoning?: string },
  lettersPerToken: number,
) =>
  endedToolAnswer({
    finish: ENGINE_DONE_REASONS.LENGTH,
    text,
    reasoning,
    calls: [
      {
        id: 'c1',
        name: 'write',
        arguments: 'x'.repeat((MAX_TOKENS - TEXT_TOKENS) * lettersPerToken),
      },
    ],
    tools: [{ name: 'write', parameters: '{"type":"object"}' }],
    usage: { inputTokens: 40, outputTokens: MAX_TOKENS },
    maxTokens: MAX_TOKENS,
  });

for (const [content, lettersPerToken] of Object.entries(LETTERS_PER_TOKEN))
  void test(`text before a cut call with ${content} is charged at most the count the buyer believes`, () => {
    for (const delivered of [
      { text: TEXT, reasoning: '' },
      { text: '', reasoning: TEXT },
      { text: TEXT.slice(0, 300), reasoning: TEXT.slice(300) },
    ]) {
      const { usage, finishReason } = cut(delivered, lettersPerToken);
      assert.equal(finishReason, ENGINE_DONE_REASONS.LENGTH);
      assert.ok(usage.outputTokens >= 1);
      assert.ok(
        usage.outputTokens <= TEXT_MOST,
        `${usage.outputTokens} tokens for a text of about ${TEXT_TOKENS}`,
      );
      assert.equal(overbilledKind(QUESTION, usage, delivered), undefined);
    }
  });

for (const { kind, text, tokens } of answers)
  void test(`${kind} before a cut call is charged close to what was delivered`, () => {
    for (const [tokenizer, count] of Object.entries(tokens))
      for (const call of CALLS) {
        const delivered = { text, reasoning: '' };
        const { usage } = endedToolAnswer({
          finish: ENGINE_DONE_REASONS.LENGTH,
          ...delivered,
          calls: [{ id: 'c1', name: 'write', arguments: call.arguments }],
          tools: [{ name: 'write', parameters: '{"type":"object"}' }],
          usage: { inputTokens: 40, outputTokens: count + call.tokens },
          maxTokens: MAX_TOKENS,
        });
        assert.ok(
          Math.abs(usage.outputTokens - count) <=
            count * Math.max(call.within, MOST_BELOW[kind] ?? 0),
          `${tokenizer}: ${usage.outputTokens} for ${count}`,
        );
        assert.equal(overbilledKind(QUESTION, usage, delivered), undefined);
      }
  });

void test('a few words before a cut call are not charged as part of the call', () => {
  assert.equal(cut({ text: 'Done.' }, 0.01).usage.outputTokens, 2);
  assert.equal(cut({ text: '' }, 1).usage.outputTokens, 1);
});

void test('the same text costs the same as reasoning, as text and split between both', () => {
  const cost = (parts: { text?: string; reasoning?: string }) =>
    cut({ text: '', ...parts }, 0.01).usage.outputTokens;
  const whole = cost({ text: TEXT });
  assert.ok(whole > 100);
  assert.equal(cost({ reasoning: TEXT }), whole);
  assert.equal(
    cost({ reasoning: TEXT.slice(0, 300), text: TEXT.slice(300) }),
    whole,
  );
});

void test('the name of a cut call takes its share of the count', () => {
  const charged = (name: string) =>
    endedToolAnswer({
      finish: ENGINE_DONE_REASONS.LENGTH,
      text: TEXT,
      calls: [{ id: 'c1', name, arguments: '' }],
      tools: [{ name, parameters: '{}' }],
      usage: { inputTokens: 40, outputTokens: 100 },
      maxTokens: 100,
    }).usage.outputTokens;
  assert.ok(charged('w') >= 98);
  assert.ok(charged('write_the_whole_file_again_'.repeat(4)) <= 90);
});

for (const [name, repeated] of Object.entries({
  spaces: ' ',
  letters: 'x',
  digits: '0',
  'a pair of characters': '0,',
  'equal signs': '=',
}))
  void test(`a cut call with millions of repeated ${name} still charges the text, and a longer call is no more work`, (t) => {
    const work = (times: number) => {
      const read = readLetters(t, 'matchAll', () => {
        const { usage, finishReason } = endedToolAnswer({
          finish: ENGINE_DONE_REASONS.LENGTH,
          text: TEXT,
          calls: [
            { id: 'c1', name: 'write', arguments: repeated.repeat(times) },
          ],
          tools: [{ name: 'write', parameters: '{"type":"object"}' }],
          usage: { inputTokens: 40, outputTokens: MAX_TOKENS },
          maxTokens: MAX_TOKENS,
        });
        assert.equal(finishReason, ENGINE_DONE_REASONS.LENGTH);
        assert.ok(usage.outputTokens >= 1 && usage.outputTokens <= TEXT_MOST);
      });
      return read.reduce((letters, length) => letters + length, 0);
    };
    const long = work(300_000);
    assert.ok(long > TEXT.length * 2, String(long));
    assert.equal(work(1_048_576), long);
    assert.equal(work(4_194_304), long);
  });

const NUMBERS = answers.find(({ kind }) => kind === 'csv nums')!;
const PLAIN = ['prose en', 'docs es', 'ts code', 'chinese'];
for (const { kind, text, tokens } of answers.filter((answer) =>
  PLAIN.includes(answer.kind),
))
  void test(`${kind} before a cut file of numbers does not pay for the numbers`, () => {
    for (const [tokenizer, count] of Object.entries(tokens)) {
      const numbers = NUMBERS.tokens[tokenizer as keyof typeof tokens];
      const { usage } = endedToolAnswer({
        finish: ENGINE_DONE_REASONS.LENGTH,
        text,
        calls: [{ id: 'c1', name: 'write', arguments: NUMBERS.text.repeat(4) }],
        tools: [{ name: 'write', parameters: '{"type":"object"}' }],
        usage: { inputTokens: 40, outputTokens: count + numbers * 4 },
        maxTokens: MAX_TOKENS,
      });
      assert.ok(
        usage.outputTokens <= count * 1.5,
        `${tokenizer}: ${usage.outputTokens} for ${count}`,
      );
    }
  });

void test('all of a very long cut call takes its share of the count', () => {
  const charged = (size: number) =>
    endedToolAnswer({
      finish: ENGINE_DONE_REASONS.LENGTH,
      text: TEXT,
      calls: [{ id: 'c1', name: 'write', arguments: 'x'.repeat(size) }],
      tools: [{ name: 'write', parameters: '{"type":"object"}' }],
      usage: { inputTokens: 40, outputTokens: 100_000 },
      maxTokens: 100_000,
    }).usage.outputTokens;
  const long = charged(262_144);
  assert.ok(Math.abs(charged(2 * 262_144) - long / 2) <= 2, String(long));
});

void test('the seller accepts the count of a text before a much longer cut call', () => {
  for (const parts of [
    { text: TEXT, reasoning: '' },
    { text: '', reasoning: TEXT },
  ]) {
    const { usage } = endedToolAnswer({
      finish: ENGINE_DONE_REASONS.LENGTH,
      ...parts,
      calls: [{ id: 'c1', name: 'write', arguments: NUMBERS.text.repeat(4) }],
      tools: [{ name: 'write', parameters: '{"type":"object"}' }],
      usage: {
        ...EMPTY_USAGE,
        inputTokens: 40,
        outputTokens: TEXT_TOKENS + 80,
      },
      maxTokens: TEXT_TOKENS + 80,
    });
    assert.equal(
      DECLARED_METER.usage(parts.text, usage, 40, [], parts.reasoning)
        ?.outputTokens,
      usage.outputTokens,
    );
    assert.equal(overbilledKind(QUESTION, usage, parts), undefined);
  }
});

void test('a cut call never charges more than the provider counted', () => {
  const { usage } = endedToolAnswer({
    finish: ENGINE_DONE_REASONS.LENGTH,
    text: TEXT,
    calls: [{ id: 'c1', name: 'write', arguments: '{' }],
    tools: [{ name: 'write', parameters: '{"type":"object"}' }],
    usage: { inputTokens: 40, outputTokens: 5 },
    maxTokens: 5,
  });
  assert.equal(usage.outputTokens, 5);
});

void test('hidden reasoning does not change what the text before a cut call costs', () => {
  const billed = (reasoningTokens: number) => {
    const { usage } = endedToolAnswer({
      finish: ENGINE_DONE_REASONS.LENGTH,
      text: TEXT,
      calls: [{ id: 'c1', name: 'write', arguments: TEXT.slice(0, 150) }],
      tools: [{ name: 'write', parameters: '{"type":"object"}' }],
      usage: {
        ...EMPTY_USAGE,
        inputTokens: 40,
        outputTokens: TEXT_TOKENS + CUT_TOKENS + reasoningTokens,
        reasoningTokens,
      },
      maxTokens: MAX_TOKENS,
    });
    return boundDeclaredUsage(QUESTION, { text: TEXT, usage })?.outputTokens;
  };
  const { likely } = textTokenBounds(TEXT);
  const plain = billed(0) ?? 0;
  assert.ok(plain > 150);
  for (const hidden of [1, 50, 150, 200, 5000]) {
    const output = billed(hidden) ?? 0;
    assert.ok(output >= plain && output <= likely, `${hidden}: ${output}`);
  }
});

void test('a cut call with no text and hidden reasoning still bills the question', () => {
  const usage = { inputTokens: 40, outputTokens: 1, reasoningTokens: 1 };
  assert.deepEqual(boundDeclaredUsage(QUESTION, { text: '', usage }), {
    inputTokens: 40,
    outputTokens: 1,
  });
});
